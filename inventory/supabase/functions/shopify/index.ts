// Supabase Edge Function "shopify" – two-way stock sync between Sask Inventory and Shopify.
//
//   POST {action:"push"}   (signed-in app user)  send app stock changes to Shopify
//   POST {action:"pull"}   (signed-in app user)  import products + match stock to Shopify
//   POST {action:"setup"}  (signed-in app user)  register the Shopify stock webhook
//   POST from Shopify (inventory_levels/update webhook, HMAC-signed) → update app stock
//
// Secrets (Edge Functions → Secrets): SHOPIFY_SHOP, SHOPIFY_CLIENT_ID, SHOPIFY_CLIENT_SECRET,
// optional SHOPIFY_LOCATION_ID. SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
// Deploy with JWT verification OFF (Shopify cannot send a Supabase token); app calls are
// checked below instead.

import { createClient } from "jsr:@supabase/supabase-js@2";

const SHOP = (Deno.env.get("SHOPIFY_SHOP") ?? "").replace(/\.myshopify\.com$/, "").replace(/^https?:\/\//, "");
const CLIENT_ID = Deno.env.get("SHOPIFY_CLIENT_ID") ?? "";
const CLIENT_SECRET = Deno.env.get("SHOPIFY_CLIENT_SECRET") ?? "";
const API = "2026-10";
const CRON_SECRET = Deno.env.get("CRON_SECRET") ?? "";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "content-type": "application/json" } });

// ---------- Shopify API ----------

let token: { value: string; exp: number } | null = null;
async function accessToken() {
  if (token && token.exp > Date.now() + 60_000) return token.value;
  const res = await fetch(`https://${SHOP}.myshopify.com/admin/oauth/access_token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: CLIENT_ID, client_secret: CLIENT_SECRET }),
  });
  if (!res.ok) throw new Error(`Shopify login failed (${res.status}): ${await res.text()}`);
  const d = await res.json();
  token = { value: d.access_token, exp: Date.now() + (d.expires_in ?? 86399) * 1000 };
  return token.value;
}

async function gql<T = any>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://${SHOP}.myshopify.com/admin/api/${API}/graphql.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Shopify-Access-Token": await accessToken() },
      body: JSON.stringify({ query, variables }),
    });
    const body = await res.json().catch(() => ({}));
    const throttled = res.status === 429 || body.errors?.some?.((e: any) => e.extensions?.code === "THROTTLED");
    if (throttled && attempt < 4) {
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      continue;
    }
    if (!res.ok || body.errors) throw new Error(`Shopify: ${JSON.stringify(body.errors ?? body).slice(0, 300)}`);
    return body.data as T;
  }
}

let locationId = Deno.env.get("SHOPIFY_LOCATION_ID") || "";
async function location() {
  if (locationId) return locationId.startsWith("gid://") ? locationId : `gid://shopify/Location/${locationId}`;
  const d = await gql(`{ locations(first: 20) { nodes { id name isActive } } }`);
  const all = d.locations.nodes.filter((l: any) => l.isActive);
  locationId = (all.find((l: any) => /cairo/i.test(l.name)) ?? all[0]).id;
  return locationId;
}

const gid = (type: string, id: string | number) => (String(id).startsWith("gid://") ? String(id) : `gid://shopify/${type}/${id}`);
const num = (g: string) => g.split("/").pop()!;
const uuidFromId = (prefix: string, id: string) => {
  const hex = (prefix + BigInt(num(id)).toString(16)).padStart(32, "0").slice(-32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
};

// ---------- helpers ----------

/** app movements not yet in Shopify, per variant */
async function unpushedByVariant(variantIds: string[]) {
  const map = new Map<string, number>();
  if (!variantIds.length) return map;
  const { data, error } = await admin
    .from("stock_movements")
    .select("variant_id, delta")
    .eq("source", "app")
    .is("shopify_pushed_at", null)
    .limit(5000); // only a handful wait at any time; filtering by id here made the request too long for big pulls
  if (error) throw error;
  const want = new Set(variantIds);
  for (const m of data) if (want.has(m.variant_id)) map.set(m.variant_id, (map.get(m.variant_id) ?? 0) + m.delta);
  return map;
}

/** Make the app quantity match Shopify's, keeping app changes that are still on their way. */
async function matchShopify(v: { id: string; quantity: number }, shopifyQty: number, pending: number, note: string) {
  const diff = shopifyQty - (v.quantity - pending);
  if (!diff) return 0;
  const { error } = await admin.from("stock_movements").insert({
    id: crypto.randomUUID(),
    variant_id: v.id,
    delta: diff,
    reason: "shopify",
    note,
    source: "shopify",
    user_email: "Shopify",
    shopify_pushed_at: new Date().toISOString(),
  });
  if (error) throw error;
  return diff;
}

const SHOPIFY_REASON: Record<string, string> = {
  receive: "received",
  return: "restock",
  damage: "damaged",
  defect: "damaged",
  used: "correction",
  count: "cycle_count_available",
  sale: "correction",
  adjust: "correction",
};

// ---------- push: app → Shopify ----------

async function push() {
  const stock = await pushStock();
  const details = await pushVariantDetails();
  return { ...stock, details };
}

async function sarRate() {
  const { data } = await admin.from("app_settings").select("value").eq("key", "sar_to_egp").maybeSingle();
  const n = Number(data?.value);
  return n > 0 ? n : 13;
}

/** SKU and price edited in the app → Shopify. Cost prices stay in the app only (the owner does not want them in Shopify). */
async function pushVariantDetails() {
  const { data: rows, error } = await admin
    .from("variants")
    .select("id, sku, price, cost, cost_currency, shopify_variant_id, products!inner(shopify_product_id)")
    .eq("shopify_dirty", true)
    .not("shopify_variant_id", "is", null)
    .limit(250);
  if (error) throw error;
  if (!rows?.length) return { updated: 0 };
  const byProduct = new Map<string, any[]>();
  for (const r of rows as any[]) {
    const pid = r.products?.shopify_product_id;
    if (!pid) continue;
    byProduct.set(pid, [...(byProduct.get(pid) ?? []), r]);
  }
  let updated = 0;
  const errors: string[] = [];
  for (const [pid, list] of byProduct) {
    const variants = list.map((r) => ({
      id: gid("ProductVariant", r.shopify_variant_id),
      ...(r.price != null ? { price: String(r.price) } : {}),
      inventoryItem: { sku: r.sku ?? "" },
    }));
    try {
      const d = await gql(
        `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
          productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } }
        }`,
        { productId: gid("Product", pid), variants },
      );
      const ue = d.productVariantsBulkUpdate.userErrors;
      if (ue?.length) throw new Error(ue.map((e: any) => e.message).join("; "));
      await admin.from("variants").update({ shopify_dirty: false }).in("id", list.map((r) => r.id));
      updated += list.length;
    } catch (e) {
      errors.push(String((e as Error).message).slice(0, 200));
    }
  }
  return { updated, errors };
}

async function pushStock() {
  const { data: rows, error } = await admin
    .from("stock_movements")
    .select("id, delta, reason, variant_id, variants!inner(id, shopify_variant_id, shopify_inventory_item_id)")
    .eq("source", "app")
    .is("shopify_pushed_at", null)
    .order("created_at")
    .limit(200);
  if (error) throw error;
  if (!rows?.length) return { pushed: 0, skipped: 0, failed: 0 };

  // claim the rows first so a webhook echo (or a second phone) does not count them twice
  const now = new Date().toISOString();
  const { data: claimed, error: ce } = await admin
    .from("stock_movements")
    .update({ shopify_pushed_at: now, shopify_error: null })
    .in("id", rows.map((r) => r.id))
    .is("shopify_pushed_at", null)
    .select("id");
  if (ce) throw ce;
  const mine = new Set(claimed.map((c) => c.id));
  const work = rows.filter((r) => mine.has(r.id)) as any[];

  // look up missing Shopify inventory item ids
  const need = [...new Set(work.filter((r) => r.variants.shopify_variant_id && !r.variants.shopify_inventory_item_id).map((r) => r.variants.shopify_variant_id))];
  for (let i = 0; i < need.length; i += 100) {
    const d = await gql(`query($ids:[ID!]!){ nodes(ids:$ids){ ... on ProductVariant { id inventoryItem { id } } } }`, {
      ids: need.slice(i, i + 100).map((x) => gid("ProductVariant", x)),
    });
    for (const n of d.nodes.filter(Boolean)) {
      const item = num(n.inventoryItem.id);
      await admin.from("variants").update({ shopify_inventory_item_id: item }).eq("shopify_variant_id", num(n.id));
      for (const r of work) if (r.variants.shopify_variant_id === num(n.id)) r.variants.shopify_inventory_item_id = item;
    }
  }

  const loc = await location();
  let pushed = 0, skipped = 0, failed = 0;
  for (const r of work) {
    const item = r.variants.shopify_inventory_item_id;
    if (!item) {
      skipped++;
      await admin.from("stock_movements").update({ shopify_error: "Not in Shopify" }).eq("id", r.id);
      continue;
    }
    try {
      // Shopify requires the quantity we expect before the change (changeFromQuantity)
      const lv = await gql(`query($id: ID!, $loc: ID!) { inventoryItem(id: $id) { inventoryLevel(locationId: $loc) { quantities(names: ["available"]) { quantity } } } }`,
        { id: gid("InventoryItem", item), loc });
      const from = lv.inventoryItem?.inventoryLevel?.quantities?.[0]?.quantity ?? 0;
      const d = await gql(
        `mutation($input: InventoryAdjustQuantitiesInput!, $key: String!) {
          inventoryAdjustQuantities(input: $input) @idempotent(key: $key) { userErrors { code message } }
        }`,
        {
          key: r.id, // movement id: a retry never adjusts Shopify twice
          input: {
            name: "available",
            reason: SHOPIFY_REASON[r.reason] ?? "correction",
            changes: [{ delta: r.delta, changeFromQuantity: from, inventoryItemId: gid("InventoryItem", item), locationId: loc }],
          },
        },
      );
      const ue = d.inventoryAdjustQuantities.userErrors;
      if (ue?.length) throw new Error(ue.map((e: any) => e.message).join("; "));
      pushed++;
    } catch (e) {
      failed++;
      await admin.from("stock_movements").update({ shopify_pushed_at: null, shopify_error: String((e as Error).message).slice(0, 300) }).eq("id", r.id);
    }
  }
  return { pushed, skipped, failed };
}

// ---------- pull: Shopify → app (products + stock) ----------

/** Shein product page from its product number, e.g. https://ar.shein.com/Iridescent-Purple-Bomber-Jacket-p-23061788.html */
function sheinUrl(title: string, id: string) {
  const slug = title.replace(/[^A-Za-z0-9]+/g, " ").trim().split(/\s+/).map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase()).join("-");
  return `https://ar.shein.com/${slug || "item"}-p-${id}.html`;
}

async function pull() {
  const loc = await location();
  const shopify: any[] = [];
  let after: string | null = null;
  do {
    const d: any = await gql(
      `query($after: String, $loc: ID!) {
        productVariants(first: 50, after: $after) {
          pageInfo { hasNextPage endCursor }
          nodes {
            id title sku price
            media(first: 1) { nodes { preview { image { url } } } }
            product { id handle title productType status featuredMedia { preview { image { url } } } translations(locale: "ar") { key value } shein: metafield(namespace: "custom", key: "shein_id") { value } media(first: 6) { nodes { preview { image { url } } } } }
            inventoryItem { id tracked unitCost { amount } inventoryLevel(locationId: $loc) { quantities(names: ["available"]) { quantity } } }
          }
        }
      }`,
      { after, loc },
    );
    shopify.push(...d.productVariants.nodes);
    after = d.productVariants.pageInfo.hasNextPage ? d.productVariants.pageInfo.endCursor : null;
  } while (after);

  const [{ data: products, error: pe }, { data: variants, error: ve }] = await Promise.all([
    admin.from("products").select("id, handle, title, title_ar, product_type, image_url, archived, shopify_product_id, supplier_url, images, status"),
    admin.from("variants").select("id, product_id, title, sku, barcode, price, quantity, archived, cost, shopify_dirty, shopify_variant_id, shopify_inventory_item_id, image_url"),
  ]);
  if (pe || ve) throw pe ?? ve;
  const pByShopify = new Map(products!.filter((p) => p.shopify_product_id).map((p) => [p.shopify_product_id, p]));
  const pByHandle = new Map(products!.filter((p) => p.handle).map((p) => [p.handle, p]));
  const vByShopify = new Map(variants!.filter((v) => v.shopify_variant_id).map((v) => [v.shopify_variant_id, v]));

  // everything is collected first and written in a few batch calls (free-tier compute limits)
  const productRows = new Map<string, Record<string, unknown>>();
  const variantRows: Record<string, unknown>[] = [];
  const appState: { id: string; quantity: number; qty: number; tracked: boolean }[] = [];
  let newProducts = 0, newVariants = 0;

  for (const sv of shopify) {
    const sp = sv.product;
    const spId = num(sp.id);
    const existingP = pByShopify.get(spId) ?? pByHandle.get(sp.handle);
    const pid = existingP?.id ?? uuidFromId("a", spId);
    if (!productRows.has(spId)) {
      const row = {
        id: pid,
        handle: sp.handle,
        title: sp.title,
        product_type: sp.productType || null,
        image_url: sp.featuredMedia?.preview?.image?.url?.split("?")[0] ?? null,
        archived: sp.status === "ARCHIVED",
        status: sp.status ?? null,
        shopify_product_id: spId,
        title_ar: (sp.translations ?? []).find((t: any) => t.key === "title")?.value ?? null,
        images: (sp.media?.nodes ?? []).map((m: any) => m.preview?.image?.url?.split("?")[0]).filter(Boolean),
      };
      // Shein product number saved on the Shopify product (metafield custom.shein_id) -> link to the Shein page
      const sheinId = String(sp.shein?.value ?? "").match(/\d{5,}/)?.[0];
      if (sheinId) (row as Record<string, unknown>).supplier_url = sheinUrl(sp.title, sheinId);
      const changed = !existingP || Object.entries(row).some(([k, v]) => (Array.isArray(v) ? JSON.stringify(v) !== JSON.stringify((existingP as any)[k] ?? []) : (existingP as any)[k] !== v));
      if (!existingP) newProducts++;
      productRows.set(spId, changed ? row : {});
    }

    const svId = num(sv.id);
    const v = vByShopify.get(svId);
    const shopCost = sv.inventoryItem.unitCost?.amount != null ? Number(sv.inventoryItem.unitCost.amount) : null;
    const row: Record<string, unknown> = {
      id: v?.id ?? uuidFromId("b", svId),
      product_id: pid,
      title: sv.title,
      // edits made in the app that are not in Shopify yet win over Shopify's values
      sku: v?.shopify_dirty ? v.sku : sv.sku || null,
      barcode: v?.barcode ?? `SWS${svId.slice(-7)}`,
      price: v?.shopify_dirty ? Number(v.price) : Number(sv.price),
      shopify_variant_id: svId,
      shopify_inventory_item_id: num(sv.inventoryItem.id),
      archived: sp.status === "ARCHIVED",
      // the colour's own photo in Shopify (falls back to the product photo in the app)
      image_url: sv.media?.nodes?.[0]?.preview?.image?.url?.split("?")[0] ?? null,
    };
    if ((!v || v.cost == null) && shopCost) Object.assign(row, { cost: shopCost, cost_currency: "EGP" });
    const changed = !v || Object.entries(row).some(([k, val]) => (k === "price" ? Number((v as any)[k]) !== val : (v as any)[k] !== val));
    if (!v) newVariants++;
    if (changed) variantRows.push(row);
    appState.push({
      id: row.id as string,
      quantity: v?.quantity ?? 0,
      qty: sv.inventoryItem.inventoryLevel?.quantities?.[0]?.quantity ?? 0,
      tracked: sv.inventoryItem.tracked,
    });
  }

  // new products without a SKU get the next one for their type (one SKU per product)
  const skuResult = await assignMissingSkus(shopify, variantRows, variants!);

  const pRows = [...productRows.values()].filter((r) => Object.keys(r).length);
  for (let i = 0; i < pRows.length; i += 500) {
    const { error } = await admin.from("products").upsert(pRows.slice(i, i + 500));
    if (error) throw error;
  }
  for (let i = 0; i < variantRows.length; i += 500) {
    const { error } = await admin.from("variants").upsert(variantRows.slice(i, i + 500));
    if (error) throw error;
  }

  // one batch of stock movements so app quantities equal Shopify (keeping unsent app changes)
  const pending = await unpushedByVariant(appState.map((a) => a.id));
  const now = new Date().toISOString();
  const moves = appState
    .filter((a) => a.tracked)
    .map((a) => ({ a, diff: a.qty - (a.quantity - (pending.get(a.id) ?? 0)) }))
    .filter((x) => x.diff !== 0)
    .map(({ a, diff }) => ({
      id: crypto.randomUUID(),
      variant_id: a.id,
      delta: diff,
      reason: "shopify",
      note: "Matched to Shopify",
      source: "shopify",
      user_email: "Shopify",
      shopify_pushed_at: now,
    }));
  for (let i = 0; i < moves.length; i += 500) {
    const { error } = await admin.from("stock_movements").insert(moves.slice(i, i + 500));
    if (error) throw error;
  }

  // sizes deleted in Shopify
  const live = new Set(shopify.map((s) => num(s.id)));
  const gone = variants!.filter((v) => v.shopify_variant_id && !live.has(v.shopify_variant_id) && !v.archived).map((v) => v.id);
  if (gone.length) await admin.from("variants").update({ archived: true }).in("id", gone);

  // (no blanket "synced at" stamp here: touching every row made all phones re-download the catalogue)
  await setSetting("last_pull", new Date().toISOString());
  return { shopifyVariants: shopify.length, newProducts, newVariants, stockChanged: moves.length, hidden: gone.length, skusAssigned: skuResult };
}

// ---------- automatic SKUs for new products ----------

const SKU_PREFIX: Record<string, string> = {
  Dresses: "D", Tops: "T", Bottoms: "B", Vests: "V", Jackets: "J",
  "Matching Set": "MS", "Beach Set": "BS", Accessories: "A", Bags: "BG",
};

async function assignMissingSkus(shopify: any[], variantRows: Record<string, unknown>[], appVariants: any[]) {
  // highest number used so far per prefix, from Shopify and the app
  const max: Record<string, number> = {};
  const seen = (sku: string | null | undefined) => {
    const m = /^([A-Z]+)-(\d+)$/.exec(sku ?? "");
    if (m) max[m[1]] = Math.max(max[m[1]] ?? 100, Number(m[2]));
  };
  shopify.forEach((sv) => seen(sv.sku));
  appVariants.forEach((v) => seen(v.sku));
  const dirty = new Set(appVariants.filter((v) => v.shopify_dirty).map((v) => v.shopify_variant_id));

  const byProduct = new Map<string, any[]>();
  for (const sv of shopify) byProduct.set(sv.product.id, [...(byProduct.get(sv.product.id) ?? []), sv]);
  let assigned = 0;
  for (const [productId, list] of byProduct) {
    if (list.some((sv) => sv.sku || dirty.has(num(sv.id)))) continue; // already has a SKU
    const prefix = SKU_PREFIX[list[0].product.productType] ?? "P";
    max[prefix] = (max[prefix] ?? 100) + 1;
    const sku = `${prefix}-${max[prefix]}`;
    const d = await gql(
      `mutation($p: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $p, variants: $v) { userErrors { message } } }`,
      { p: productId, v: list.map((sv) => ({ id: sv.id, inventoryItem: { sku } })) },
    );
    if (d.productVariantsBulkUpdate.userErrors?.length) continue;
    for (const sv of list) {
      sv.sku = sku;
      const row = variantRows.find((r) => r.shopify_variant_id === num(sv.id));
      if (row) row.sku = sku;
      else variantRows.push({ ...rowForSku(sv, appVariants), sku });
    }
    assigned += list.length;
  }
  return assigned;
}

/** Existing app row for a variant whose other fields did not change (so it only needs the SKU). */
function rowForSku(sv: any, appVariants: any[]) {
  const v = appVariants.find((x) => x.shopify_variant_id === num(sv.id));
  return { id: v.id, product_id: v.product_id, title: v.title, barcode: v.barcode, price: Number(v.price), shopify_variant_id: v.shopify_variant_id, shopify_inventory_item_id: v.shopify_inventory_item_id, archived: v.archived };
}

// ---------- orders & customers: Shopify → app ----------

const money = (m: any) => (m?.shopMoney?.amount != null ? Number(m.shopMoney.amount) : null);

const ORDER_FIELDS = `
  id name createdAt updatedAt processedAt cancelledAt closedAt
  displayFinancialStatus displayFulfillmentStatus paymentGatewayNames note tags email phone currencyCode customerLocale
  totalPriceSet { shopMoney { amount } } subtotalPriceSet { shopMoney { amount } }
  totalShippingPriceSet { shopMoney { amount } } totalDiscountsSet { shopMoney { amount } }
  currentTotalPriceSet { shopMoney { amount } } currentSubtotalPriceSet { shopMoney { amount } }
  currentShippingPriceSet { shopMoney { amount } } currentTotalDiscountsSet { shopMoney { amount } }
  customer { id }
  shippingAddress { name phone address1 address2 city province }
  shippingLine { title }
  lineItems(first: 50) { nodes { title variantTitle quantity currentQuantity sku originalUnitPriceSet { shopMoney { amount } } discountedTotalSet { shopMoney { amount } } variant { id } image { url } } }`;

const CUSTOMER_FIELDS = `
  id displayName firstName lastName note tags createdAt updatedAt numberOfOrders amountSpent { amount }
  defaultEmailAddress { emailAddress } defaultPhoneNumber { phoneNumber }
  defaultAddress { address1 address2 city province phone }`;

/** Wall-clock time in Cairo -> UTC ISO string (handles Egypt summer time). */
function cairoToUtc(y: number, mo: number, d: number, h: number, mi: number) {
  const naive = Date.UTC(y, mo, d, h, mi);
  const f = new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Cairo", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(new Date(naive)).map((x) => [x.type, x.value]));
  const offset = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) - naive;
  return new Date(naive - offset).toISOString();
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** Orders moved from the previous store keep their real date in the note ("placed Nov 24, 2025 10:34 PM (Cairo time)")
 * or a tag ("original-date-2025-11-24"); Shopify's own date is the import day. */
function originalOrderInfo(note: string | null | undefined, tags: string[] = []) {
  let created: string | null = null;
  const m = note?.match(/placed (\w{3}) (\d{1,2}), (\d{4}) (\d{1,2}):(\d{2}) ?([AP]M)/i);
  if (m) {
    const mo = MONTHS.indexOf(m[1].toLowerCase());
    let h = +m[4] % 12;
    if (m[6].toUpperCase() === "PM") h += 12;
    if (mo >= 0) created = cairoToUtc(+m[3], mo, +m[2], h, +m[5]);
  }
  if (!created) {
    const t = tags.find((x) => /^original-date-\d{4}-\d{2}-\d{2}$/.test(x));
    if (t) {
      const [y, mo, d] = t.slice(14).split("-").map(Number);
      created = cairoToUtc(y, mo - 1, d, 12, 0);
    }
  }
  const cancelled = /Status at export: Canceled/i.test(note ?? "") || tags.includes("status-canceled");
  return { created, cancelled };
}

function orderRow(o: any) {
  const orig = originalOrderInfo(o.note, o.tags ?? []);
  return {
    id: num(o.id),
    name: o.name,
    created_at: orig.created ?? o.createdAt,
    updated_at: o.updatedAt,
    processed_at: o.processedAt,
    cancelled_at: o.cancelledAt ?? (orig.cancelled ? orig.created ?? o.createdAt : null),
    closed_at: o.closedAt,
    financial_status: o.displayFinancialStatus,
    fulfillment_status: o.displayFulfillmentStatus,
    payment_gateways: o.paymentGatewayNames ?? [],
    note: o.note,
    tags: o.tags ?? [],
    email: o.email,
    phone: o.phone ?? o.shippingAddress?.phone ?? null,
    currency: o.currencyCode,
    locale: o.customerLocale ?? null,
    // current amounts include order edits (items removed or added after the order was placed)
    total: money(o.currentTotalPriceSet ?? o.totalPriceSet),
    subtotal: money(o.currentSubtotalPriceSet ?? o.subtotalPriceSet),
    shipping: money(o.currentShippingPriceSet ?? o.totalShippingPriceSet),
    discounts: money(o.currentTotalDiscountsSet ?? o.totalDiscountsSet),
    customer_id: o.customer?.id ? num(o.customer.id) : null,
    shipping_address: o.shippingAddress,
    shipping_title: o.shippingLine?.title ?? null,
    // items removed by an order edit keep a line with current quantity 0: leave them out
    line_items: (o.lineItems?.nodes ?? []).filter((l: any) => (l.currentQuantity ?? l.quantity) > 0).map((l: any) => ({
      title: l.title,
      variant_title: l.variantTitle,
      quantity: l.currentQuantity ?? l.quantity,
      sku: l.sku,
      price: money(l.originalUnitPriceSet),
      total: (l.currentQuantity ?? l.quantity) === l.quantity ? money(l.discountedTotalSet) : ((money(l.discountedTotalSet) ?? 0) / Math.max(1, l.quantity)) * l.currentQuantity,
      shopify_variant_id: l.variant?.id ? num(l.variant.id) : null,
      image: l.image?.url?.split("?")[0] ?? null,
    })),
  };
}

/* ---------- Bosta ---------- */
const BOSTA = "https://app.bosta.co/api/v2";
async function bosta(path: string, init: RequestInit = {}) {
  const key = Deno.env.get("BOSTA_API_KEY");
  if (!key) throw new Error("BOSTA_API_KEY is not set");
  const res = await fetch(BOSTA + path, { ...init, headers: { "content-type": "application/json", authorization: key, ...(init.headers ?? {}) } });
  const text = await res.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body };
}

const BOSTA_EG = "60e4482c7cb7d4bc4849c4d5";
const BOSTA_PICKUP_LOCATION = "K0jNqW3mGw"; // Giza, 6 October, October Gardens (owner's default pickup location)
const BOSTA_TRACK = "https://bosta.co/tracking-shipments?shipment-number=";
const bostaMsg = (r: { status: number; body: any }) => (typeof r.body === "object" ? r.body?.message || JSON.stringify(r.body).slice(0, 200) : String(r.body).slice(0, 200)) || `Bosta answered ${r.status}`;
let bostaCityCache: any[] | null = null;
const bostaDistrictCache = new Map<string, any[]>();
async function bostaCities() {
  if (bostaCityCache) return bostaCityCache;
  const r = await bosta(`/cities?countryId=${BOSTA_EG}`);
  if (r.status !== 200) throw new Error(`Bosta cities: ${bostaMsg(r)}`);
  return (bostaCityCache = r.body?.data?.list ?? []);
}
async function bostaDistricts(cityId: string) {
  if (bostaDistrictCache.has(cityId)) return bostaDistrictCache.get(cityId)!;
  const r = await bosta(`/cities/${cityId}/districts`);
  if (r.status !== 200) throw new Error(`Bosta areas: ${bostaMsg(r)}`);
  const list = Array.isArray(r.body?.data) ? r.body.data : [];
  bostaDistrictCache.set(cityId, list);
  return list;
}
/** lower case, Arabic letter variants unified, "el"/"al"/"ال" prefixes dropped */
const bnorm = (x: string) => ` ${String(x ?? "").toLowerCase()
  .replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/[ً-ْ]/g, "")
  .replace(/[\u060C\u061B\u061F\u0640]/g, " ").replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660))
  .replace(/[^a-z0-9؀-ۿ]+/g, " ")
  .replace(/(^|\s)(el|al)\s?(?=[a-z])/g, "$1").replace(/(^|\s)ال(?=\S)/g, "$1")
  .replace(/\s+/g, " ").trim()} `;
const CITY_WORDS: Record<string, string[]> = {
  Cairo: ["cairo", "القاهره", "nasr city", "مدينه نصر", "heliopolis", "مصر الجديده", "new cairo", "تجمع", "maadi", "معادي", "rehab", "رحاب", "shorouk", "شروق", "obour", "عبور", "mokattam", "مقطم"],
  Giza: ["giza", "جيزه", "october", "اكتوبر", "zayed", "زايد", "haram", "هرم", "dokki", "دقي", "mohandessin", "مهندسين", "faisal", "فيصل"],
  Alexandria: ["alexandria", "اسكندريه", "alex"],
};
async function bostaArea(text: string, province: string) {
  const cities = await bostaCities();
  // spellings people use -> Bosta's names
  const SYN: [RegExp, string][] = [[/gad[ie]da/gi, "gedida"], [/heliopolis/gi, "heliopolis masr gedida"], [/nozaha/gi, "nozha"], [/nozha gedida|new nozha/gi, "new nozha"], [/tagamo?u?a|tagmo3|التجمع/gi, "new cairo"], [/manial/gi, "manyal"], [/(tagamo?u?a|tagammoa|التجمع)\s*(5|الخامس)|fifth settlement|5th settlement/gi, "5th settlement fifth settlement"], [/(tagamo?u?a|tagammoa|التجمع)\s*(1|الاول)|first settlement/gi, "1st settlement"], [/champ?[oi]ll?[io]on|شامبليون/gi, "downtown cairo"], [/rab[a3]a|رابعه/gi, "nasr city"], [/zamalek|الزمالك/gi, "zamalek"]];
  let raw = `${text} ${province}`;
  for (const [re, to] of SYN) raw = raw.replace(re, (m) => `${m} ${to}`);
  const t = bnorm(raw);
  const p = bnorm(province);
  const found = (w: string) => { const n = bnorm(w); return n.trim().length >= 3 && t.includes(n); };
  let cands = cities.filter((c: any) => [c.name, c.nameAr, c.alias, ...(CITY_WORDS[c.name] ?? [])].filter(Boolean).some(found));
  // Shopify addresses often say Cairo for Giza areas (and the other way round): always look in both
  if (!cands.length || cands.some((c: any) => /cairo|giza/i.test(c.name))) {
    for (const n of ["Cairo", "Giza"]) { const c = cities.find((x: any) => x.name === n); if (c && !cands.includes(c)) cands.push(c); }
  }
  let best: any = null;
  for (const c of cands) {
    for (const d of await bostaDistricts(c._id)) {
      // "Heliopolis Square (Masr ElGedida)": try the name with and without the part in brackets
      const parts = (x: string) => { const m = String(x ?? "").match(/^(.*?)\s*\((.*)\)\s*$/); return m ? [x, m[1]] : [x]; };
      const zoneMain = d.districtName === d.zoneName || bnorm(d.districtName).includes(bnorm(d.zoneName)) ? 1 : 0; // the zone's own district wins a zone-only match
      const names: [string, number][] = [...parts(d.districtName).map((n) => [n, 2] as [string, number]), ...parts(d.districtOtherName).map((n) => [n, 2] as [string, number]), [d.zoneName, zoneMain], [d.zoneOtherName, zoneMain]];
      for (const [name, bonus] of names) {
        const n = bnorm(name);
        if (n.trim().length < 3 || !t.includes(n)) continue;
        const inProv = [c.name, c.nameAr].some((x) => x && p.includes(bnorm(x)));
        const score = n.trim().length + bonus + (inProv ? 1 : 0);
        if (!best || score > best.score) best = { score, cityId: c._id, cityName: c.name, districtId: d.districtId, districtName: d.districtName, zoneName: d.zoneName };
      }
    }
  }
  return best ? { ...best, cities: null } : { cityId: cands[0]?._id ?? null, cityName: cands[0]?.name ?? null, districtId: null, districtName: null, zoneName: null };
}
/** Cairo date (YYYY-MM-DD) for today's pickup; after 1 pm or on Friday it moves to the next working day. */
function bostaPickupDate() {
  const now = new Date(Date.now() + 2 * 3600_000); // Cairo time (UTC+2)
  const d = new Date(now);
  if (now.getUTCHours() >= 13) d.setUTCDate(d.getUTCDate() + 1);
  while (d.getUTCDay() === 5) d.setUTCDate(d.getUTCDate() + 1); // no pickups on Friday
  return d.toISOString().slice(0, 10);
}
/** One Bosta pickup per day for all shipments: created by the first shipment of the day, reused after that. */
async function bostaEnsurePickup() {
  const date = bostaPickupDate();
  const { data } = await admin.from("app_settings").select("value").eq("key", "bosta_pickup").maybeSingle();
  if ((data?.value as any)?.date === date) return { pickupId: (data!.value as any).id, date, created: false };
  // a pickup for that day already open in Bosta (made in the portal or by a tap at the same moment): join it
  const s = await bosta("/pickups/search?pageId=1&pageLimit=50");
  const open = ((s.body?.data?.list ?? []) as any[]).find((p) => String(p.scheduledDate ?? "").slice(0, 10) === date && !/cancel|done|complete|picked/i.test(String(p.state?.value ?? p.state ?? "")));
  if (open?._id || open?.puid) {
    const id = open._id ?? open.puid;
    await admin.from("app_settings").upsert({ key: "bosta_pickup", value: { date, id } });
    return { pickupId: id, date, created: false };
  }
  const r = await bosta("/pickups", { method: "POST", body: JSON.stringify({ businessLocationId: BOSTA_PICKUP_LOCATION, scheduledDate: date }) });
  const id = r.body?.data?._id ?? r.body?.data?.puid ?? null;
  if (r.status >= 300 || !id) throw new Error(bostaMsg(r));
  await admin.from("app_settings").upsert({ key: "bosta_pickup", value: { date, id } });
  return { pickupId: id, date, created: true };
}
/** Shipping label PDF (base64) for a Bosta delivery. */
async function bostaAwb(deliveryId: string, tracking: string) {
  const tries = [`/deliveries/mass-awb?ids=${deliveryId}&requestedAwbType=A5`, `/deliveries/mass-awb?ids=${deliveryId}&requestedAwbType=A6`, `/deliveries/awb/${deliveryId}`, `/deliveries/mass-awb?ids=${tracking}`];
  let last = "";
  for (const t of tries) {
    const r = await bosta(t);
    const d = r.body?.data;
    const b64 = typeof d === "string" ? d : d?.data ?? d?.pdf ?? null;
    if (r.status === 200 && typeof b64 === "string" && b64.length > 500) return b64.replace(/^data:application\/pdf;base64,/, "");
    last = `${t}: ${bostaMsg(r)}`;
  }
  throw new Error(last);
}
type BostaInput = { orderName: string; name: string; phone: string; address: string; province?: string; cod: number; description: string; quantity: number; comment?: string; cityId?: string; districtId?: string };
async function bostaCreate(i: BostaInput) {
  const ref = String(i.orderName ?? "").replace(/\D/g, "");
  if (!ref || !i.name || !i.phone || !i.address) throw new Error("Missing name, phone or address");
  // never the same order twice
  const { data: dup } = await admin.from("shipments").select("tracking").eq("order_name", `#${ref}`).ilike("courier", "bosta%").neq("status", "cancelled").limit(1);
  if (dup?.length) throw new Error(`#${ref} already has a Bosta shipment (${dup[0].tracking})`);
  let area: any;
  if (i.districtId && i.cityId) {
    const c = (await bostaCities()).find((x: any) => x._id === i.cityId);
    area = { cityId: i.cityId, cityName: c?.name, districtId: i.districtId };
  } else area = await bostaArea(i.address, i.province ?? "");
  if (!area.districtId) return { needArea: true, cityId: area.cityId, cityName: area.cityName };
  const [firstName, ...rest] = i.name.trim().split(/\s+/);
  const phone = i.phone.replace(/\D/g, "").replace(/^20(?=1\d{9}$)/, "0");
  const body = {
    type: 10,
    specs: { packageType: "Parcel", size: "SMALL", packageDetails: { itemsCount: Math.max(1, Number(i.quantity) || 1), description: String(i.description).slice(0, 200) } },
    notes: i.comment ?? "",
    cod: Math.max(0, Math.round(Number(i.cod) || 0)),
    dropOffAddress: { city: area.cityName, districtId: area.districtId, firstLine: i.address.slice(0, 250) },
    businessReference: ref,
    receiver: { firstName, lastName: rest.join(" ") || firstName, phone },
    businessLocationId: BOSTA_PICKUP_LOCATION,
    allowToOpenPackage: true,
  };
  const r = await bosta("/deliveries?apiVersion=1", { method: "POST", body: JSON.stringify(body) });
  const d = r.body?.data;
  if (r.status >= 300 || !d?.trackingNumber) throw new Error(`Bosta did not create it: ${bostaMsg(r)}`);
  const tracking = String(d.trackingNumber);
  const who = { order_name: `#${ref}`, customer: i.name };
  let pdf: string | null = null, pdfError: string | null = null, pickupError: string | null = null, pickup: any = null;
  try { pdf = await bostaAwb(d._id, tracking); } catch (e) { pdfError = String((e as Error).message); await courierIssue("Bosta", `#${ref} (${tracking}): label could not be downloaded: ${pdfError}`, who); }
  try { pickup = await bostaEnsurePickup(); } catch (e) { pickupError = String((e as Error).message); await courierIssue("Bosta", `#${ref} (${tracking}) was created but today's pickup could not be booked: ${pickupError}`, who); }
  return { tracking, deliveryId: d._id, area: { city: area.cityName, district: area.districtName ?? null }, pdf, pdfError, pickup, pickupError };
}
async function courierIssue(courier: string, detail: string, r: { order_name?: string | null; order_id?: string | null; customer?: string | null } = {}) {
  await admin.from("wa_alerts").insert({ order_name: r.order_name ?? courier, order_id: r.order_id ?? null, customer: r.customer ?? null, kind: `${courier} problem`, detail });
}
/** Hourly: reads each open Bosta shipment's status; a change updates the shipment and pops an alert. */
async function bostaStatus() {
  const since = new Date(Date.now() - 60 * 86400_000).toISOString();
  const { data: rows, error } = await admin.from("shipments").select("id, order_id, order_name, tracking, status, cod_amount, recipient, nok_status").ilike("courier", "bosta%").gte("created_at", since).not("status", "eq", "cancelled");
  if (error) throw error;
  let checked = 0, changed = 0;
  for (const r of rows ?? []) {
    if (r.nok_status && /^(delivered|returned|terminated|lost|damaged|archived|cancel)/i.test(r.nok_status)) continue;
    try {
      const res = await bosta(`/deliveries/business/${encodeURIComponent(r.tracking)}`);
      checked++;
      const st = res.body?.data?.state?.value ?? res.body?.data?.state;
      if (res.status !== 200 || !st) { await courierIssue("Bosta", `Status check for ${r.tracking} failed: ${bostaMsg(res)}`, r); continue; }
      const now = new Date().toISOString();
      const patch: Record<string, unknown> = { nok_checked_at: now };
      if (st !== r.nok_status) {
        Object.assign(patch, { nok_status: st, status: appStatus(st, r.status), updated_at: now });
        changed++;
        if (r.nok_status) await admin.from("wa_alerts").insert({ order_name: r.order_name ?? r.tracking, order_id: r.order_id, customer: r.recipient?.name ?? null, phone: r.recipient?.phone ?? null, total: r.cod_amount, kind: `Bosta: ${st}`, detail: [`Was ${r.nok_status}`, `Tracking ${r.tracking}`].join(" · ") });
      }
      await admin.from("shipments").update(patch).eq("id", r.id);
    } catch (e) { await courierIssue("Bosta", `Status check for ${r.tracking} failed: ${String((e as Error).message)}`, r); }
  }
  return { checked, changed };
}

async function bostaCheck() {
  const out: Record<string, unknown> = { key: !!Deno.env.get("BOSTA_API_KEY") };
  for (const path of ["/pickup-locations", "/cities?countryId=60e4482c7cb7d4bc4849c4d5"]) {
    try {
      const r = await bosta(path);
      out[path] = { status: r.status, sample: JSON.stringify(r.body).slice(0, 600) };
    } catch (e) { out[path] = { error: String((e as Error).message) }; }
  }
  return out;
}

/** Turn a draft product ACTIVE on the website (only from the owner's "Push to live" button). */
async function publishProduct(productId: string) {
  const { data: p, error } = await admin.from("products").select("id, shopify_product_id, title").eq("id", productId).maybeSingle();
  if (error) throw error;
  if (!p?.shopify_product_id) throw new Error("This product is not on Shopify");
  const d = await gql(`mutation($id: ID!) { productUpdate(product: { id: $id, status: ACTIVE }) { product { status handle } userErrors { message } } }`, { id: gid("Product", p.shopify_product_id) });
  const err = d.productUpdate.userErrors?.[0]?.message;
  if (err) throw new Error(err);
  await admin.from("products").update({ status: "ACTIVE", handle: d.productUpdate.product.handle, updated_at: new Date().toISOString() }).eq("id", p.id);
  return { status: "ACTIVE", handle: d.productUpdate.product.handle };
}

/** Delete a product from Shopify for good and hide it in the app. Sales history and stock movements stay. */
async function deleteProduct(productId: string) {
  const { data: p, error } = await admin.from("products").select("id, shopify_product_id, title").eq("id", productId).maybeSingle();
  if (error) throw error;
  if (!p) throw new Error("Product not found");
  if (p.shopify_product_id) {
    const d = await gql(`mutation($id: ID!) { productDelete(input: { id: $id }) { deletedProductId userErrors { message } } }`, { id: gid("Product", p.shopify_product_id) });
    const err = d.productDelete.userErrors?.[0]?.message;
    // already gone from Shopify: still hide it in the app
    if (err && !/not exist|not found/i.test(err)) throw new Error(err);
  }
  const at = new Date().toISOString();
  await admin.from("variants").update({ archived: true, updated_at: at }).eq("product_id", p.id);
  await admin.from("products").update({ archived: true, status: "ARCHIVED", updated_at: at }).eq("id", p.id);
  return { deleted: p.title };
}

function customerRow(c: any) {
  const a = c.defaultAddress;
  return {
    id: num(c.id),
    name: c.displayName,
    first_name: c.firstName,
    last_name: c.lastName,
    email: c.defaultEmailAddress?.emailAddress ?? null,
    phone: c.defaultPhoneNumber?.phoneNumber ?? a?.phone ?? null,
    address: a ?? null,
    city: a?.city ?? null,
    orders_count: Number(c.numberOfOrders ?? 0),
    amount_spent: Number(c.amountSpent?.amount ?? 0),
    note: c.note,
    tags: c.tags ?? [],
    created_at: c.createdAt,
    updated_at: c.updatedAt,
  };
}

async function getSetting(key: string) {
  const { data } = await admin.from("app_settings").select("value").eq("key", key).maybeSingle();
  return data?.value ?? null;
}
async function setSetting(key: string, value: unknown) {
  await admin.from("app_settings").upsert({ key, value });
}

/** Imports orders and customers changed since the last run (everything the first time). */
async function syncOrdersAndCustomers(full = false) {
  const out: Record<string, number> = {};
  for (const kind of ["customers", "orders"] as const) {
    const cursorKey = `${kind}_cursor`;
    const since = full ? null : ((await getSetting(cursorKey)) as string | null);
    const query = since ? `updated_at:>='${since}'` : null;
    let after: string | null = null;
    let count = 0;
    let newest = since ?? "";
    do {
      const d: any = await gql(
        `query($after: String, $query: String) {
          ${kind}(first: ${kind === "orders" ? 50 : 100}, after: $after, query: $query, sortKey: UPDATED_AT) {
            pageInfo { hasNextPage endCursor }
            nodes { ${kind === "orders" ? ORDER_FIELDS : CUSTOMER_FIELDS} }
          }
        }`,
        { after, query },
      );
      const nodes = d[kind].nodes;
      if (nodes.length) {
        const rows = nodes.map(kind === "orders" ? orderRow : customerRow);
        const { error } = await admin.from(kind).upsert(rows);
        if (error) throw error;
        count += rows.length;
        for (const n of nodes) if (n.updatedAt > newest) newest = n.updatedAt;
      }
      after = d[kind].pageInfo.hasNextPage ? d[kind].pageInfo.endCursor : null;
    } while (after);
    if (newest) await setSetting(cursorKey, newest);
    out[kind] = count;
  }
  return out;
}

async function refreshOrder(id: string | number) {
  const d = await gql(`query($id: ID!) { order(id: $id) { ${ORDER_FIELDS} } }`, { id: gid("Order", id) });
  if (!d.order) return { ignored: "order not found" };
  const { error } = await admin.from("orders").upsert(orderRow(d.order));
  if (error) throw error;
  if (d.order.customer?.id) await refreshCustomer(num(d.order.customer.id));
  return { order: d.order.name };
}

async function refreshCustomer(id: string | number) {
  const d = await gql(`query($id: ID!) { customer(id: $id) { ${CUSTOMER_FIELDS} } }`, { id: gid("Customer", id) });
  if (!d.customer) return { ignored: "customer not found" };
  const { error } = await admin.from("customers").upsert(customerRow(d.customer));
  if (error) throw error;
  return { customer: num(d.customer.id) };
}

// ---------- setup: register webhooks ----------

const TOPICS = [
  "INVENTORY_LEVELS_UPDATE", "ORDERS_CREATE", "ORDERS_UPDATED", "ORDERS_CANCELLED",
  "CUSTOMERS_CREATE", "CUSTOMERS_UPDATE", "PRODUCTS_CREATE", "PRODUCTS_UPDATE", "PRODUCTS_DELETE",
];

async function setup() {
  const uri = `${SUPABASE_URL}/functions/v1/shopify`;
  const d = await gql(`{ webhookSubscriptions(first: 100) { nodes { id topic uri } } }`);
  const have = new Set(d.webhookSubscriptions.nodes.filter((w: any) => w.uri === uri).map((w: any) => w.topic));
  const added: string[] = [];
  for (const topic of TOPICS) {
    if (have.has(topic)) continue;
    const r = await gql(
      `mutation($topic: WebhookSubscriptionTopic!, $uri: String!) {
        webhookSubscriptionCreate(topic: $topic, webhookSubscription: { uri: $uri, format: JSON }) {
          webhookSubscription { id } userErrors { message }
        }
      }`,
      { topic, uri },
    );
    const ue = r.webhookSubscriptionCreate.userErrors;
    if (ue?.length) throw new Error(`${topic}: ${ue.map((e: any) => e.message).join("; ")}`);
    added.push(topic);
  }
  return { webhook: added.length ? "connected" : "already connected", added };
}

// ---------- team: name + password accounts ----------

const TEAM_DOMAIN = "team.shopwithsask.com";
const usernameToEmail = (u: string) => `${u.trim().toLowerCase()}@${TEAM_DOMAIN}`;

async function teamAction(caller: any, body: any) {
  if (caller.app_metadata?.role !== "owner") throw new Error("Only the owner can manage the team");
  if (body.action === "team-list") {
    const { data, error } = await admin.auth.admin.listUsers({ perPage: 200 });
    if (error) throw error;
    return {
      users: data.users
        .filter((u) => !u.email?.startsWith("claude-test-"))
        .map((u) => ({
          id: u.id,
          login: u.email?.endsWith(`@${TEAM_DOMAIN}`) ? u.email.split("@")[0] : u.email,
          name: u.user_metadata?.name ?? null,
          role: u.app_metadata?.role ?? "staff",
          last_sign_in_at: u.last_sign_in_at,
        })),
    };
  }
  if (body.action === "team-create") {
    const username = String(body.username ?? "").trim().toLowerCase();
    if (!/^[a-z0-9._-]{2,32}$/.test(username)) throw new Error("Username: 2-32 English letters or numbers, no spaces");
    if (String(body.password ?? "").length < 8) throw new Error("Password must be at least 8 characters");
    const { data, error } = await admin.auth.admin.createUser({
      email: usernameToEmail(username),
      password: body.password,
      email_confirm: true,
      user_metadata: { name: body.name || username },
      app_metadata: { role: body.role === "shipping" ? "shipping" : "staff" },
    });
    if (error) throw new Error(/already/i.test(error.message) ? "That username is taken" : error.message);
    return { id: data.user.id };
  }
  if (body.action === "team-password") {
    if (String(body.password ?? "").length < 8) throw new Error("Password must be at least 8 characters");
    const { error } = await admin.auth.admin.updateUserById(body.id, { password: body.password });
    if (error) throw error;
    return { ok: true };
  }
  if (body.action === "team-delete" || body.action === "team-password") {
    const { data: target } = await admin.auth.admin.getUserById(String(body.id ?? ""));
    if (!target?.user) throw new Error("User not found");
    if (target.user.app_metadata?.role === "owner") throw new Error("The owner account cannot be changed here");
  }
  if (body.action === "team-delete") {
    if (body.id === caller.id) throw new Error("You cannot remove your own account");
    const { error } = await admin.auth.admin.deleteUser(body.id);
    if (error) throw error;
    return { ok: true };
  }
  throw new Error("unknown team action");
}

// ---------- offline sale: record an order in Shopify ----------

type SaleItem = { shopifyVariantId?: string | null; title: string; quantity: number; price: number };
type Sale = {
  customer: { name?: string; phone?: string; address?: string; city?: string; customerId?: string | null };
  items: SaleItem[];
  shipping?: { title: string; price: number };
  discount?: number;
  note?: string;
  paid: boolean;
  fulfilled: boolean;
  draftOnly?: boolean; // marks the order as a Shopify test order
};

const egpMoney = (n: number) => ({ amount: Number(n || 0).toFixed(2), currencyCode: "EGP" });

/** Records an offline sale as a real Shopify order (paid or cash on delivery, delivered now or not).
 * Shopify deducts the stock; the order comes back to the app through the orders webhook.
 * No tax lines are added (the store charges no tax). */
/** Read-only check: app stock against Shopify, variant by variant. */
async function stockCheck() {
  const loc = await location();
  const shop: any[] = [];
  let after: string | null = null;
  do {
    const d: any = await gql(
      `query($after: String, $loc: ID!) { productVariants(first: 100, after: $after) { pageInfo { hasNextPage endCursor }
        nodes { id title sku product { title status } inventoryItem { tracked inventoryLevel(locationId: $loc) { quantities(names: ["available"]) { quantity } } } } } }`,
      { after, loc },
    );
    shop.push(...d.productVariants.nodes);
    after = d.productVariants.pageInfo.hasNextPage ? d.productVariants.pageInfo.endCursor : null;
  } while (after);
  const { data: vs, error } = await admin.from("variants").select("id, sku, title, quantity, archived, shopify_variant_id, products!inner(title, archived)");
  if (error) throw error;
  const byShop = new Map(shop.map((x) => [num(x.id), x]));
  const pending = await unpushedByVariant(vs!.map((v: any) => v.id));
  const mismatch: unknown[] = [], missing: unknown[] = [], draft: unknown[] = [], untracked: unknown[] = [];
  let appPieces = 0, shopPieces = 0;
  for (const v of vs as any[]) {
    if (v.archived || v.products.archived) continue;
    const sv = v.shopify_variant_id ? byShop.get(v.shopify_variant_id) : null;
    if (v.quantity > 0) appPieces += v.quantity;
    if (!sv) {
      if (v.quantity !== 0) missing.push({ sku: v.sku, title: v.products.title, size: v.title, app: v.quantity });
      continue;
    }
    const q = sv.inventoryItem.inventoryLevel?.quantities?.[0]?.quantity ?? 0;
    if (!sv.inventoryItem.tracked) untracked.push({ sku: v.sku, title: v.products.title, size: v.title, app: v.quantity });
    if (sv.product.status === "DRAFT" && v.quantity > 0) draft.push({ sku: v.sku, title: v.products.title, size: v.title, app: v.quantity });
    if (q !== v.quantity) mismatch.push({ sku: v.sku, title: v.products.title, size: v.title, app: v.quantity, shopify: q, unsent: pending.get(v.id) ?? 0 });
  }
  for (const sv of shop) {
    if (sv.product.status === "ARCHIVED") continue;
    const q = sv.inventoryItem.inventoryLevel?.quantities?.[0]?.quantity ?? 0;
    if (q > 0) shopPieces += q;
  }
  return { appPieces, shopPieces, shopVariants: shop.length, mismatch, missing, draft, untracked };
}

// ---------- shipping ----------

async function accessScopes() {
  const d = await gql(`{ currentAppInstallation { accessScopes { handle } } }`);
  return d.currentAppInstallation.accessScopes.map((x: any) => x.handle);
}

/** Marks a Shopify order as shipped, with the courier and tracking number (optionally emails the customer). */
async function fulfillOrder(orderId: string, t: { company?: string; number?: string; url?: string; notify?: boolean }) {
  if (!/^\d+$/.test(String(orderId))) throw new Error("bad order id");
  const d = await gql(
    `query($id: ID!) { order(id: $id) { fulfillmentOrders(first: 10) { nodes { id status supportedActions { action } } } } }`,
    { id: `gid://shopify/Order/${orderId}` },
  );
  const open = (d.order?.fulfillmentOrders?.nodes ?? []).filter((f: any) => f.supportedActions.some((a: any) => a.action === "CREATE_FULFILLMENT"));
  if (!open.length) {
    // already shipped: put the (new) tracking number on the latest shipment instead
    if (t.number) {
      const f = await gql(`query($id: ID!) { order(id: $id) { fulfillments(first: 10) { id status } } }`, { id: `gid://shopify/Order/${orderId}` });
      const last = (f.order?.fulfillments ?? []).filter((x: any) => x.status === "SUCCESS").pop();
      if (last) {
        const u = await gql(
          `mutation($id: ID!, $t: FulfillmentTrackingInput!, $n: Boolean) { fulfillmentTrackingInfoUpdate(fulfillmentId: $id, trackingInfoInput: $t, notifyCustomer: $n) { fulfillment { id } userErrors { field message } } }`,
          { id: last.id, n: !!t.notify, t: { number: String(t.number).slice(0, 100), ...(t.company ? { company: String(t.company).slice(0, 100) } : {}), ...(t.url && /^https:\/\//.test(t.url) ? { url: t.url } : {}) } },
        );
        const ue = u.fulfillmentTrackingInfoUpdate.userErrors;
        if (ue?.length) throw new Error(ue.map((e: any) => e.message).join("; "));
        await refreshOrder(orderId);
        return { fulfilled: true, trackingUpdated: true };
      }
    }
    await refreshOrder(orderId);
    return { fulfilled: false, reason: "Already shipped in Shopify" };
  }
  const fulfillment: Record<string, unknown> = {
    lineItemsByFulfillmentOrder: open.map((f: any) => ({ fulfillmentOrderId: f.id })),
    notifyCustomer: !!t.notify,
  };
  if (t.number) fulfillment.trackingInfo = { number: String(t.number).slice(0, 100), ...(t.company ? { company: String(t.company).slice(0, 100) } : {}), ...(t.url && /^https:\/\//.test(t.url) ? { url: t.url } : {}) };
  const r = await gql(
    `mutation($f: FulfillmentInput!) { fulfillmentCreate(fulfillment: $f) { fulfillment { id status } userErrors { field message } } }`,
    { f: fulfillment },
  );
  const errs = r.fulfillmentCreate.userErrors;
  if (errs?.length) throw new Error(errs.map((e: any) => e.message).join("; "));
  await refreshOrder(orderId);
  return { fulfilled: true };
}

/* ---------- Nok Courier tracking: every hour, read each open shipment's public status page ---------- */

const NOK_TRACK = "https://ots.nokcourier.com/shipment-status/?q=";
const NOK_DONE = /settled|returned|lost|damage|cancel/i;

const stripTags = (h: string) => h.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

function parseNok(html: string) {
  const pill = html.match(/class="status-pill[^"]*"[^>]*>([\s\S]*?)<\/span>/i);
  if (!pill) return null;
  const status = stripTags(pill[1]);
  const loc = html.match(/fa-location-dot[^>]*><\/i>([^<]*)</i)?.[1]?.trim() ?? null;
  const msg = html.match(/class="alert alert-light[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
  return { status, location: loc, message: msg ? stripTags(msg[1]) : null };
}

/** Nok status -> the app's own shipment status */
function appStatus(nok: string, current: string) {
  const n = nok.toLowerCase();
  if (/ready to return|returned|return/.test(n)) return "returned";
  if (/unsuccess|failed|attempt|not delivered|postpon|reschedul/.test(n)) return "picked_up"; // failed attempt: still with the courier
  if (/\bdelivered\b/.test(n) && !/out for|undeliver|ready for/.test(n) || /settled|cashier|operation/.test(n)) return "delivered";
  if (/out for delivery|transit|ready for delivery|hub|picked/.test(n)) return "picked_up";
  return current;
}

async function nokStatus() {
  const since = new Date(Date.now() - 60 * 86400_000).toISOString();
  const { data: rows, error } = await admin
    .from("shipments")
    .select("id, order_id, order_name, tracking, status, cod_amount, recipient, nok_status")
    .ilike("courier", "nok%")
    .gte("created_at", since)
    .not("status", "eq", "cancelled");
  if (error) throw error;
  let checked = 0, changed = 0;
  for (const r of rows ?? []) {
    if (!/^\d{6,}$/.test(r.tracking ?? "") || (r.nok_status && NOK_DONE.test(r.nok_status))) continue;
    try {
      const res = await fetch(NOK_TRACK + encodeURIComponent(r.tracking), { headers: { "user-agent": "Mozilla/5.0 (inventory status check)" } });
      if (!res.ok) { await nokIssue(`Status check for AWB ${r.tracking} failed: Nok answered ${res.status}.`, r); continue; }
      const p = parseNok(await res.text());
      checked++;
      if (!p) { await nokIssue(`Could not read the status of AWB ${r.tracking} on Nok's tracking page.`, r); continue; }
      const now = new Date().toISOString();
      const patch: Record<string, unknown> = { nok_checked_at: now, nok_location: p.location };
      if (p.status !== r.nok_status) {
        patch.nok_status = p.status;
        patch.status = appStatus(p.status, r.status);
        patch.updated_at = now;
        changed++;
        if (r.nok_status) await admin.from("wa_alerts").insert({
          order_name: r.order_name ?? r.tracking,
          order_id: r.order_id,
          customer: r.recipient?.name ?? null,
          phone: r.recipient?.phone ?? null,
          total: r.cod_amount,
          kind: `Nok: ${p.status}`,
          detail: [`Was ${r.nok_status}`, p.location, p.message, `AWB ${r.tracking}`].filter(Boolean).join(" · "),
        });
      }
      await admin.from("shipments").update(patch).eq("id", r.id);
    } catch (e) {
      console.error("nok", r.tracking, String(e));
      await nokIssue(`Status check for AWB ${r.tracking} failed: ${String((e as Error).message ?? e)}`, r);
    }
    await new Promise((ok) => setTimeout(ok, 400)); // gentle on their site
  }
  return { checked, changed };
}

/** Anything that stops Nok work becomes an alert in the app (pop-up + Alerts page), once per 6 hours per problem. */
async function nokIssue(detail: string, ref?: { order_name?: string | null; order_id?: string | null; customer?: string | null }) {
  try {
    const since = new Date(Date.now() - 6 * 3600_000).toISOString();
    const text = detail.slice(0, 500);
    const { data } = await admin.from("wa_alerts").select("id").eq("kind", "Nok problem").eq("detail", text).gte("created_at", since).limit(1);
    if (data?.length) return;
    await admin.from("wa_alerts").insert({ kind: "Nok problem", detail: text, order_name: ref?.order_name ?? "Nok", order_id: ref?.order_id ?? null, customer: ref?.customer ?? null });
  } catch (e) {
    console.error("nokIssue", String(e));
  }
}

/* ---------- Nok portal session (login saved as server secrets NOK_USERNAME / NOK_PASSWORD; never returned) ---------- */
const NOK = "https://ots.nokcourier.com";
class NokSession {
  jar = new Map<string, string>();
  cookie() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "); }
  keep(res: Response) {
    const all = (res.headers as any).getSetCookie?.() ?? (res.headers.get("set-cookie") ? [res.headers.get("set-cookie")] : []);
    for (const c of all) { const [kv] = String(c).split(";"); const i = kv.indexOf("="); if (i > 0) this.jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim()); }
  }
  async get(path: string) {
    const res = await fetch(NOK + path, { headers: { cookie: this.cookie(), "user-agent": "Mozilla/5.0" }, redirect: "manual" });
    this.keep(res);
    return { status: res.status, location: res.headers.get("location"), html: await res.text() };
  }
  async post(path: string, form: Record<string, string>, referer = NOK + path) {
    const res = await fetch(NOK + path, {
      method: "POST",
      headers: { cookie: this.cookie(), "content-type": "application/x-www-form-urlencoded", referer, "x-csrftoken": this.jar.get("csrftoken") ?? "", "user-agent": "Mozilla/5.0" },
      body: new URLSearchParams(form).toString(),
      redirect: "manual",
    });
    this.keep(res);
    return { status: res.status, location: res.headers.get("location"), html: await res.text() };
  }
  async login() {
    const user = Deno.env.get("NOK_USERNAME"), pass = Deno.env.get("NOK_PASSWORD");
    if (!user || !pass) throw new Error("Nok login not saved (NOK_USERNAME / NOK_PASSWORD)");
    const page = await this.get("/accounts/login/?next=/");
    const csrf = page.html.match(/name="csrfmiddlewaretoken" value="([^"]+)"/)?.[1] ?? "";
    const r = await this.post("/accounts/login/?next=/", { csrfmiddlewaretoken: csrf, next: "/", username: user, password: pass }, NOK + "/accounts/login/?next=/");
    const ok = r.status === 302 && !/login/.test(r.location ?? "");
    if (!ok) throw new Error("Nok login failed: check the username and password");
    return true;
  }
}

/** Nok REST API (key saved as server secret NOK_API_KEY; never returned). */
async function nokApi(path: string, init: { method?: string; body?: unknown } = {}) {
  const key = Deno.env.get("NOK_API_KEY");
  if (!key) throw new Error("NOK_API_KEY not saved");
  const res = await fetch(NOK + path, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json" },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await res.text();
  let data: any = text;
  try { data = JSON.parse(text); } catch {}
  if (!res.ok) throw new Error(`Nok ${path} ${res.status}: ${typeof data === "string" ? data.slice(0, 200) : JSON.stringify(data).slice(0, 300)}`);
  return data;
}

const NOK_SUBACCOUNT = 275; // Shop With Sask
const NOK_PRODUCT_TYPE = 1; // Lines

async function nokZones(governorateId: number) {
  const d = await nokApi(`/governorates/${Number(governorateId)}/zones/`);
  return d.results ?? [];
}

const b64 = (buf: ArrayBuffer) => {
  let s = "";
  const a = new Uint8Array(buf);
  for (let i = 0; i < a.length; i += 0x8000) s += String.fromCharCode(...a.subarray(i, i + 0x8000));
  return btoa(s);
};

/** The AWB PDF from the portal (the same file as "Print AWB"). */
async function nokAwbPdf(shipmentId: number) {
  const ses = new NokSession();
  await ses.login();
  const res = await fetch(`${NOK}/sender/shipment/${Number(shipmentId)}/awb/`, { headers: { cookie: ses.cookie(), "user-agent": "Mozilla/5.0" } });
  const buf = await res.arrayBuffer();
  if (!res.ok || !(res.headers.get("content-type") ?? "").includes("pdf")) throw new Error(`AWB PDF not available (${res.status})`);
  return b64(buf);
}

type NokShipmentInput = {
  orderName: string; description: string; quantity?: number; governorateId: number; zoneId: number;
  name: string; address: string; phone: string; phone2?: string; cod: number; comment?: string;
};

/** One tap: create the shipment (AWB right away), put it into today's open pickup (Nok opens a new one
 * only when none is open), then fetch the AWB PDF. Never creates the same order twice. */
async function nokCreate(i: NokShipmentInput) {
  const ref = String(i.orderName ?? "").replace(/\D/g, "");
  if (!ref || !i.governorateId || !i.zoneId || !i.name || !i.phone || !i.address) throw new Error("Missing name, phone, address, governorate or zone");
  // already in Nok? reuse it
  const drafts = (await nokApi("/draft-shipments/")).results ?? [];
  let draft = drafts.find((d: any) => String(d.reference_number) === ref);
  if (!draft) {
    const r = await nokApi("/draft-shipments/", {
      method: "POST",
      body: {
        item_description: String(i.description).slice(0, 250), quantity: Math.max(1, Number(i.quantity) || 1), weight: 1,
        governorate_id: Number(i.governorateId), zone_id: Number(i.zoneId), billing_product_type: NOK_PRODUCT_TYPE,
        Receiver_name: i.name, Receiver_company_name: "", Receiver_address: i.address, Receiver_contact_1: i.phone,
        Receiver_contact_2: i.phone2 ?? "", Receiver_email: "", initial_cash: Math.max(0, Math.round(Number(i.cod) || 0)),
        visa: 0, visa_installment: 0, bank_name: null, comment: i.comment ?? "", reference_number: ref,
      },
    });
    draft = { id: r.data.id, air_way_bill: r.data.air_way_bill, converted: false, converted_shipment_id: null };
  }
  let shipmentId = draft.converted_shipment_id as number | null;
  let pickupId: number | null = null;
  let pickupError: string | null = null;
  if (!draft.converted) {
    try {
      const c = await nokApi("/draft-shipments/bulk-convert/", { method: "POST", body: { draft_ids: [draft.id], subaccount_id: NOK_SUBACCOUNT } });
      pickupId = c.data?.pickup_id ?? null;
      shipmentId = c.data?.shipments?.[0]?.shipment_id ?? null;
      if (!shipmentId) pickupError = (c.data?.errors ?? []).map((e: any) => (typeof e === "string" ? e : JSON.stringify(e))).join("; ") || c.message || "not added to pickup";
    } catch (e) {
      pickupError = String((e as Error).message);
    }
  }
  let pdf: string | null = null;
  let pdfError: string | null = null;
  if (shipmentId) {
    try { pdf = await nokAwbPdf(shipmentId); } catch (e) { pdfError = String((e as Error).message); }
  }
  const who = { order_name: `#${ref}`, customer: i.name };
  if (pickupError) await nokIssue(`#${ref} (AWB ${draft.air_way_bill}) was created but not added to the pickup: ${pickupError}`, who);
  if (pdfError) await nokIssue(`#${ref} (AWB ${draft.air_way_bill}): label could not be downloaded: ${pdfError}`, who);
  return { awb: String(draft.air_way_bill), draftId: draft.id, shipmentId, pickupId, pickupError, pdf, pdfError, existed: drafts.some((d: any) => d.id === draft.id) };
}

/** Nok's own message on a page (alerts / errors), as plain text. */
function nokMessage(html: string) {
  const m = html.match(/class="[^"]*(?:alert|error|invalid-feedback|messages)[^"]*"[^>]*>([\s\S]{0,600}?)<\/(?:div|li|ul|span)>/i);
  const t = stripTags(m ? m[1] : html.replace(/<(script|style)[\s\S]*?<\/\1>/g, "")).slice(0, 300);
  return t || "no message";
}

/** Takes a shipment out of the open pickup request with the portal's own "Remove" button (only shown
 * until the pickup is locked). The shipment goes back to "Created" in Nok, with the same AWB. */
async function nokRemoveFromPickup(awb: string) {
  if (!/^\d{6,}$/.test(awb)) throw new Error("Not a Nok AWB");
  const ses = new NokSession();
  await ses.login();
  const list = await ses.get(`/sender/subaccounts/${NOK_SUBACCOUNT}/pickups/`);
  const pickups = [...new Set([...list.html.matchAll(/\/sender\/pickup\/(\d+)\/sender\//g)].map((m) => m[1]))];
  let lastFail = "";
  for (const id of pickups.slice(0, 5)) {
    const page = await ses.get(`/sender/pickup/${id}/sender/`);
    const html = page.html;
    if (!html.includes(awb)) continue;
    // the part of the page about this shipment (its row or card)
    const blocks: string[] = [];
    for (const m of html.matchAll(new RegExp(awb, "g"))) blocks.push(html.slice(Math.max(0, m.index! - 1500), m.index! + 2500));
    const csrf = html.match(/name="csrfmiddlewaretoken" value="([^"]+)"/)?.[1] ?? "";
    for (const b of blocks) {
      // a form whose action or button says remove
      for (const f of b.matchAll(/<form[^>]*action="([^"]+)"[^>]*>([\s\S]*?)<\/form>/g)) {
        if (!/remove|postpone|unassign|return-to-created|delete/i.test(f[1] + f[2])) continue;
        const fields: Record<string, string> = { csrfmiddlewaretoken: csrf };
        for (const i of f[2].matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/g)) fields[i[1]] = i[2];
        const r = await ses.post(f[1], fields, `${NOK}/sender/pickup/${id}/sender/`);
        if (r.status < 400) return { removed: true, pickupId: id, via: f[1] };
        lastFail = `Nok answered ${r.status}: ${nokMessage(r.html)}`;
      }
      // or a link / button with a remove address
      const link = b.match(/(?:href|data-url|data-href|formaction)="([^"]*(?:remove|postpone|unassign)[^"]*)"/i)?.[1];
      if (link) {
        const r = await ses.post(link, { csrfmiddlewaretoken: csrf }, `${NOK}/sender/pickup/${id}/sender/`);
        if (r.status < 400) return { removed: true, pickupId: id, via: link };
        lastFail = `Nok answered ${r.status}: ${nokMessage(r.html)}`;
      }
    }
    if (lastFail) throw new Error(lastFail);
    if (/Adding Shipments Disabled/i.test(html)) {
      const why = stripTags(html.match(/Adding Shipments Disabled[\s\S]{0,300}?(?=<\/div>\s*<\/div>|Add Shipment)/i)?.[0] ?? "Adding Shipments Disabled");
      throw new Error(`Pickup #${id} is locked by Nok ("${why}"). Only Nok can remove AWB ${awb} now.`);
    }
    throw new Error(`Nok shows no Remove button for AWB ${awb} in pickup #${id}.`);
  }
  throw new Error(`AWB ${awb} was not found in your recent Nok pickups.`);
}

/** Read-only check of the API key: subaccounts, product types, governorates. */
async function nokApiCheck() {
  const [sub, types, gov] = await Promise.all([nokApi("/subaccounts/"), nokApi("/product-types/"), nokApi("/governorates/")]);
  return { key: true, subaccounts: sub.results ?? sub, productTypes: types.results ?? types, governorates: gov.results ?? gov };
}

/** Read-only look at a portal page (forms, fields, links) to build the automation. */
async function nokPage(path: string, from = 0, len = 3000) {
  const s = new NokSession();
  await s.login();
  const p = await s.get(path);
  const forms = [...p.html.matchAll(/<form[^>]*>/g)].map((m) => m[0]);
  const fields = [...p.html.matchAll(/<(input|select|textarea)[^>]*name="([^"]+)"[^>]*>/g)].map((m) => `${m[1]}:${m[2]}${/type="hidden"/.test(m[0]) ? "(hidden)" : ""}`);
  const options = [...p.html.matchAll(/<select[^>]*name="([^"]+)"[^>]*>([\s\S]*?)<\/select>/g)].map((m) => ({ name: m[1], options: [...m[2].matchAll(/<option[^>]*value="([^"]*)"[^>]*>([^<]*)/g)].slice(0, 40).map((o) => `${o[1]}=${o[2].trim()}`) }));
  const links = [...new Set([...p.html.matchAll(/href="(\/[^"#]*)"/g)].map((m) => m[1]))].filter((h) => !/static|media|\.css|\.js/.test(h)).slice(0, 80);
  const buttons = [...p.html.matchAll(/<(button|a)[^>]*>([^<]{2,60})<\/(button|a)>/g)].map((m) => m[2].trim()).filter(Boolean).slice(0, 60);
  return { status: p.status, location: p.location, forms, fields, options, links, buttons, text: stripTags(p.html.replace(/<(script|style)[\s\S]*?<\/\1>/g, "")).slice(from, from + Math.min(len, 60000)) };
}

/** Monday: Nok transfers the collected cash. Reminder with the expected amount (same rules as the app's Settlement page). */
const NOK_FEES: Record<string, number> = { cairo: 80, giza: 82, alex: 85, delta: 88, north: 150, upper: 180 };
function nokZoneOf(r: any) {
  const t = [r?.province, r?.city, r?.address2, r?.address1].filter(Boolean).join(" ").toLowerCase();
  const has = (w: string[]) => w.some((x) => t.includes(x));
  if (has(["north coast", "sahel", "الساحل", "matrouh", "مطروح", "alamein", "العلمين"])) return "north";
  if (has(["alex", "اسكندري", "إسكندري"])) return "alex";
  if (has(["asyut", "assiut", "أسيوط", "sohag", "سوهاج", "qena", "قنا", "luxor", "الأقصر", "aswan", "أسوان", "minya", "المنيا", "beni suef", "بني سويف", "fayoum", "الفيوم", "red sea", "البحر الأحمر", "hurghada", "الغردقة", "sinai", "سيناء"])) return "upper";
  if (has(["sharq", "الشرقية", "dakahl", "الدقهلية", "gharb", "الغربية", "monuf", "المنوفية", "behe", "البحيرة", "kafr", "كفر", "damietta", "دمياط", "port said", "بورسعيد", "ismail", "الإسماعيلية", "suez", "السويس", "qalyub", "القليوبية"])) return "delta";
  if (has(["giza", "الجيزة", "october", "اكتوبر", "أكتوبر", "zayed", "زايد", "haram", "الهرم", "dokki", "mohandes", "faisal"])) return "giza";
  return "cairo";
}

async function settlementReminder() {
  const since = new Date(Date.now() - 60 * 86400_000).toISOString();
  const { data } = await admin.from("shipments").select("courier, status, cod_amount, recipient, nok_status, updated_at").ilike("courier", "nok%").gte("created_at", since);
  const lastMonday = new Date(); lastMonday.setUTCHours(0, 0, 0, 0); lastMonday.setUTCDate(lastMonday.getUTCDate() - 7);
  let total = 0, n = 0;
  for (const s of data ?? []) {
    const st = String(s.nok_status ?? "").toLowerCase();
    const fee = NOK_FEES[nokZoneOf(s.recipient)] * 1.14;
    if (/settled|lost|damage/.test(st)) continue;
    if (/undeliver|return|cancel|rto|refus/.test(st)) { if (new Date(s.updated_at) >= lastMonday) { total -= fee * 0.7; n++; } continue; }
    if (/\bdelivered\b|settled|cashier|operation/.test(st) && !/out for|ready for|unsuccess|failed|attempt|undeliver/.test(st)) { total += Number(s.cod_amount ?? 0) - fee; n++; }
  }
  const amount = Math.round(total);
  await admin.from("wa_alerts").insert({
    order_name: "Nok transfer",
    kind: "Payment day: Nok transfer",
    total: amount,
    detail: `Today Nok transfers your cash. Expected about ${amount.toLocaleString("en-US")} EGP from ${n} shipments. Check Settlement.`,
  });
  return { amount, shipments: n };
}

/** Return / exchange requests from the website form: copy Shopify metaobjects into public.returns and pop an alert for each new one. */
const RETURN_STATUSES = ["New", "Approved", "Item received", "Refunded", "Exchanged", "Rejected"];
async function returnsSync() {
  const d = await gql(`{ metaobjects(type: "return_request", first: 50, sortKey: "updated_at", reverse: true) { nodes { id updatedAt
    fields { key value references(first: 3) { nodes { ... on MediaImage { image { url } } } } } } } }`);
  const nodes = d.metaobjects?.nodes ?? [];
  if (!nodes.length) return { synced: 0, new: 0 };
  const { data: known } = await admin.from("returns").select("id").in("id", nodes.map((n: any) => n.id));
  const seen = new Set((known ?? []).map((r: any) => r.id));
  const rows = nodes.map((n: any) => {
    const f: Record<string, any> = {};
    for (const x of n.fields) f[x.key] = x;
    const v = (k: string) => f[k]?.value ?? null;
    let items: unknown = [];
    try { items = JSON.parse(v("items") ?? "[]"); } catch { /* keep empty */ }
    return {
      id: n.id, number: v("request_number") ?? n.id.split("/").pop(), type: v("request_type") ?? "return", status: v("status") ?? "New",
      order_name: v("order_name"), order_id: v("order_id"), customer_name: v("customer_name"), contact: v("contact"), governorate: v("governorate"),
      fee: v("fee") != null ? Number(v("fee")) : null, items, reason: v("reason"), details: v("details"),
      exchange_request: v("exchange_request"), refund_instapay: v("refund_instapay"),
      photos: (f.photos?.references?.nodes ?? []).map((r: any) => r?.image?.url).filter(Boolean),
      delivered_at: v("delivered_at"), submitted_at: v("submitted_at") ?? n.updatedAt, synced_at: new Date().toISOString(),
    };
  });
  const { error } = await admin.from("returns").upsert(rows);
  if (error) throw new Error(`returns save: ${error.message}`);
  const fresh = rows.filter((r: any) => !seen.has(r.id));
  for (const r of fresh) {
    const n = (r.items as any[]).reduce((a, i) => a + (Number(i.qty) || 1), 0);
    await admin.from("wa_alerts").insert({
      kind: r.type === "exchange" ? "Exchange request" : "Return request",
      order_name: r.order_name ?? r.number, order_id: r.order_id ? String(r.order_id).split("/").pop() : null, customer: r.customer_name, total: r.fee,
      detail: `${r.number} · ${n} item${n === 1 ? "" : "s"} · ${r.customer_name ?? ""}`.trim(),
    });
  }
  return { synced: rows.length, new: fresh.length };
}

async function returnStatus(id: string, status: string) {
  if (!RETURN_STATUSES.includes(status)) throw new Error("Unknown status");
  const r = await gql(`mutation($id: ID!, $m: MetaobjectUpdateInput!) { metaobjectUpdate(id: $id, metaobject: $m) { userErrors { message } } }`,
    { id, m: { fields: [{ key: "status", value: status }] } });
  const err = r.metaobjectUpdate?.userErrors?.[0]?.message;
  if (err) throw new Error(err);
  await admin.from("returns").update({ status }).eq("id", id);
  return { ok: true, status };
}

/** Owner-confirmed: cancel (stock back, no email, no refund) then delete an order. */
async function cancelAndDeleteOrder(orderId: string) {
  if (!/^\d+$/.test(orderId)) throw new Error("bad order id");
  const gid = `gid://shopify/Order/${orderId}`;
  const c = await gql(
    `mutation($id: ID!) { orderCancel(orderId: $id, reason: OTHER, refund: false, restock: true, notifyCustomer: false, staffNote: "Test order removed") { job { id done } orderCancelUserErrors { field message } } }`,
    { id: gid },
  );
  const ce = c.orderCancel.orderCancelUserErrors;
  if (ce?.length && !/already|cancel/i.test(ce.map((e: any) => e.message).join(" "))) throw new Error(ce.map((e: any) => e.message).join("; "));
  // cancelling runs as a job: wait until Shopify shows it cancelled
  for (let i = 0; i < 15; i++) {
    const d = await gql(`query($id: ID!) { order(id: $id) { cancelledAt } }`, { id: gid });
    if (d.order?.cancelledAt) break;
    await new Promise((ok) => setTimeout(ok, 1500));
  }
  const r = await gql(`mutation($id: ID!) { orderDelete(orderId: $id) { deletedId userErrors { field message } } }`, { id: gid });
  const re = r.orderDelete.userErrors;
  if (re?.length) throw new Error(re.map((e: any) => e.message).join("; "));
  await admin.from("orders").delete().eq("id", orderId);
  return { cancelled: true, deleted: r.orderDelete.deletedId };
}

/** Cash collected on delivery: mark the order paid in Shopify. */
async function markOrderPaid(orderId: string) {
  if (!/^\d+$/.test(String(orderId))) throw new Error("bad order id");
  const r = await gql(
    `mutation($input: OrderMarkAsPaidInput!) { orderMarkAsPaid(input: $input) { order { id displayFinancialStatus } userErrors { field message } } }`,
    { input: { id: `gid://shopify/Order/${orderId}` } },
  );
  const errs = r.orderMarkAsPaid.userErrors;
  if (errs?.length) throw new Error(errs.map((e: any) => e.message).join("; "));
  await refreshOrder(orderId);
  return { paid: true };
}

async function createOfflineOrder(sale: Sale & { payment?: string }) {
  if (!sale.items?.length) throw new Error("Add at least one item");
  const bag = (n: number) => ({ shopMoney: egpMoney(n) });
  const [firstName, ...rest] = (sale.customer.name || "Walk-in customer").trim().split(/\s+/);
  const itemsTotal = sale.items.reduce((t, i) => t + i.price * i.quantity, 0);
  const shipping = sale.shipping && sale.shipping.price > 0 ? sale.shipping : null;
  const discount = Math.min(Math.max(0, sale.discount ?? 0), itemsTotal);
  const total = itemsTotal + (shipping?.price ?? 0) - discount;
  const gateway = /instapay/i.test(sale.payment ?? "") ? "Instapay" : "Cash on Delivery (COD)";

  const order: Record<string, unknown> = {
    currency: "EGP",
    lineItems: sale.items.map((i) =>
      i.shopifyVariantId
        ? { variantId: gid("ProductVariant", i.shopifyVariantId), quantity: i.quantity, priceSet: bag(i.price) }
        : { title: i.title, quantity: i.quantity, priceSet: bag(i.price), taxable: false, requiresShipping: true },
    ),
    financialStatus: sale.paid ? "PAID" : "PENDING",
    transactions: [{ kind: "SALE", status: sale.paid ? "SUCCESS" : "PENDING", gateway, amountSet: bag(total) }],
    tags: ["offline", "sask-app"],
    sourceName: "sask-app",
    note: sale.note || null,
    shippingAddress: {
      firstName,
      lastName: rest.join(" ") || null,
      address1: sale.customer.address || null,
      city: sale.customer.city || "Cairo",
      phone: sale.customer.phone || null,
      countryCode: "EG",
    },
  };
  if (sale.fulfilled) order.fulfillmentStatus = "FULFILLED";
  if (sale.customer.phone) order.phone = sale.customer.phone;
  if (sale.customer.customerId) order.customer = { toAssociate: { id: gid("Customer", sale.customer.customerId) } };
  if (shipping) order.shippingLines = [{ title: shipping.title, priceSet: bag(shipping.price) }];
  if (discount > 0) order.discountCode = { itemFixedDiscountCode: { code: "OFFLINE-DISCOUNT", amountSet: bag(discount) } };
  if (sale.draftOnly) order.test = true;

  const r = await gql(
    `mutation($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) {
      orderCreate(order: $order, options: $options) { order { id name totalPriceSet { shopMoney { amount } } } userErrors { field message } }
    }`,
    { order, options: { inventoryBehaviour: "DECREMENT_OBEYING_POLICY", sendReceipt: false, sendFulfillmentReceipt: false } },
  );
  const ue = r.orderCreate.userErrors;
  if (ue?.length) throw new Error(ue.map((e: any) => e.message).join("; "));
  const created = r.orderCreate.order;
  await refreshOrder(num(created.id));
  return { orderId: num(created.id), name: created.name, total: Number(created.totalPriceSet.shopMoney.amount) };
}

/** Everything, once a day (scheduled in the database). */
async function daily() {
  const result: Record<string, unknown> = {};
  result.push = await push();
  result.pull = await pull();
  result.orders = await syncOrdersAndCustomers();
  result.webhooks = await setup();
  await setSetting("last_daily_sync", new Date().toISOString());
  return result;
}

// ---------- webhook: Shopify → app ----------

/** Constant-time string compare (secrets, signatures). */
function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function verifyHmac(raw: string, header: string | null) {
  if (!header) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(CLIENT_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const expected = btoa(String.fromCharCode(...sig));
  if (expected.length !== header.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ header.charCodeAt(i);
  return diff === 0;
}

async function onInventoryLevel(p: { inventory_item_id: number; location_id: number; available: number | null; updated_at: string }) {
  if (gid("Location", p.location_id) !== (await location())) return { ignored: "other location" };
  if (p.available == null) return { ignored: "untracked" };
  const item = String(p.inventory_item_id);
  let { data: v } = await admin.from("variants").select("id, quantity, shopify_synced_at").eq("shopify_inventory_item_id", item).maybeSingle();
  if (!v) {
    // first time we see this item: find its variant in Shopify
    const d = await gql(`query($id: ID!){ inventoryItem(id:$id){ variant { id } } }`, { id: gid("InventoryItem", item) });
    const svId = d.inventoryItem?.variant?.id ? num(d.inventoryItem.variant.id) : null;
    if (!svId) return { ignored: "unknown item" };
    await admin.from("variants").update({ shopify_inventory_item_id: item }).eq("shopify_variant_id", svId);
    ({ data: v } = await admin.from("variants").select("id, quantity, shopify_synced_at").eq("shopify_variant_id", svId).maybeSingle());
    if (!v) return { ignored: "not in app yet – run Refresh from Shopify" };
  }
  // webhooks can arrive out of order; skip anything older than what we already applied
  if (v.shopify_synced_at && new Date(p.updated_at) < new Date(v.shopify_synced_at)) return { ignored: "stale" };
  const pending = (await unpushedByVariant([v.id])).get(v.id) ?? 0;
  const diff = await matchShopify(v, p.available, pending, "Shopify (order or admin change)");
  await admin.from("variants").update({ shopify_synced_at: p.updated_at }).eq("id", v.id);
  return { diff };
}

// ---------- entry ----------

/** Today's SAR to EGP rate (open.er-api.com, backup fawazahmed0 currency API). Saved as sar_to_egp_live;
 * also becomes the rate used everywhere (sar_to_egp) unless the owner typed her own rate (mode "manual"). */
async function updateRate(reset = false) {
  let rate: number | null = null;
  try {
    const r = await fetch("https://open.er-api.com/v6/latest/SAR", { signal: AbortSignal.timeout(10000) });
    rate = Number((await r.json())?.rates?.EGP) || null;
  } catch { /* try the backup */ }
  if (!rate) {
    const r = await fetch("https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/sar.json", { signal: AbortSignal.timeout(10000) });
    rate = Number((await r.json())?.sar?.egp) || null;
  }
  if (!rate || rate < 5 || rate > 50) throw new Error("no exchange rate today");
  rate = Math.round(rate * 100) / 100;
  const { data: modeRow } = await admin.from("app_settings").select("value").eq("key", "sar_to_egp_mode").maybeSingle();
  const manual = !reset && modeRow?.value === "manual";
  const rows: { key: string; value: unknown }[] = [{ key: "sar_to_egp_live", value: { rate, date: new Date().toISOString().slice(0, 10) } }];
  if (!manual) rows.push({ key: "sar_to_egp", value: rate }, { key: "sar_to_egp_mode", value: "auto" });
  const { error } = await admin.from("app_settings").upsert(rows);
  if (error) throw error;
  return { rate, applied: !manual };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  if (!SHOP || !CLIENT_ID || !CLIENT_SECRET) return json({ error: "Shopify secrets are not set" }, 500);

  try {
    const hmac = req.headers.get("x-shopify-hmac-sha256");
    if (hmac) {
      const raw = await req.text();
      if (!(await verifyHmac(raw, hmac))) return json({ error: "bad signature" }, 401);
      const topic = req.headers.get("x-shopify-topic");
      const body = JSON.parse(raw);
      // a failure here is logged but answered with 200: the daily sync catches up, and Shopify keeps the webhook
      const safe = async (f: () => Promise<unknown>) => { try { return json(await f()); } catch (e) { console.error(topic, String(e)); return json({ error: "logged" }); } };
      if (topic === "inventory_levels/update") return safe(() => onInventoryLevel(body));
      if (topic?.startsWith("orders/")) return safe(() => refreshOrder(body.id));
      if (topic?.startsWith("customers/")) return safe(() => refreshCustomer(body.id));
      if (topic?.startsWith("products/")) {
        // new or edited product: re-read the catalogue (adds it, gives it a SKU); at most once a minute
        // Shopify removes a webhook that keeps failing or timing out, so: answer at once, claim the slot before
        // starting (a burst of edits runs one pull, not hundreds), and run the pull in the background
        const last = (await getSetting("last_pull")) as string | null;
        if (last && Date.now() - new Date(last).getTime() < (topic === "products/create" ? 15_000 : 60_000)) return json({ skipped: "recent pull" });
        await setSetting("last_pull", new Date().toISOString());
        const job = pull().catch((e) => console.error("background pull", String(e)));
        (globalThis as any).EdgeRuntime?.waitUntil?.(job);
        return json({ queued: "pull" });
      }
      return json({ ignored: topic });
    }

    // the daily schedule in the database sends a shared secret instead of a user token
    const cron = req.headers.get("x-cron-secret");
    if (cron) {
      if (!CRON_SECRET || !safeEqual(cron, CRON_SECRET)) return json({ error: "bad cron secret" }, 401);
      const cb = await req.json().catch(() => ({}));
      if (cb.action === "scopes") return json({ scopes: await accessScopes() }); // read-only health check
      if (cb.action === "stock-check") return json(await stockCheck()); // read-only stock audit
      if (cb.action === "fx") return json(await updateRate());
      if (cb.action === "setup") return json(await setup()); // re-creates missing webhooks
      if (cb.action === "create-order" && cb.sale) return json(await createOfflineOrder(cb.sale)); // orders placed for the owner from chat
      if (cb.action === "mark-paid" && cb.orderId) return json(await markOrderPaid(String(cb.orderId)));
      if (cb.action === "cancel-delete-order" && cb.orderId) return json(await cancelAndDeleteOrder(String(cb.orderId))); // only on the owner's confirmation
      if (cb.action === "asset-upload-url" && typeof cb.path === "string" && /^(models|ort|ocr)\/[\w./-]+$/.test(cb.path) && !cb.path.includes("..")) { // app files moved out of each app update
        const { data, error } = await admin.storage.from("app-assets").createSignedUploadUrl(cb.path, { upsert: true });
        if (error) throw error;
        return json({ url: data.signedUrl });
      }
      if (cb.action === "nok-status") return json({ nok: await nokStatus().catch(async (e) => { await nokIssue(`Hourly Nok status check failed: ${String(e.message)}`); return { error: String(e.message) }; }), bosta: await bostaStatus().catch(async (e) => { await courierIssue("Bosta", `Hourly Bosta status check failed: ${String(e.message)}`); return { error: String(e.message) }; }) }); // hourly courier status check
      if (cb.action === "bosta-check") return json(await bostaCheck());
      // scheduled go-live (owner confirmed): Shopify product ids -> ACTIVE
      if (cb.action === "publish-products") {
        const out: Record<string, string> = {};
        for (const sid of (cb.ids ?? []) as string[]) {
          const { data: p } = await admin.from("products").select("id").eq("shopify_product_id", String(sid)).maybeSingle();
          try { out[sid] = p ? (await publishProduct(p.id)).status : "not in app"; } catch (e) { out[sid] = String((e as Error).message); }
        }
        return json(out);
      }
      if (cb.action === "bosta-area") return json(await bostaArea(String(cb.text ?? ""), String(cb.province ?? ""))); // test the area matching (read-only)
      if (cb.action === "bosta-get" && typeof cb.path === "string" && /^\/(cities|pickup-locations|pickups|deliveries\/business)/.test(cb.path)) return json(await bosta(cb.path)); // read-only lookups // confirms the Bosta key works (never returns the key)
      if (cb.action === "nok-api-check") return json(await nokApiCheck().catch((e) => ({ key: !!Deno.env.get("NOK_API_KEY"), error: String(e.message) })));
      if (cb.action === "nok-check") return json({ username: !!Deno.env.get("NOK_USERNAME"), password: !!Deno.env.get("NOK_PASSWORD"), login: await new NokSession().login().then(() => "ok", (e) => String(e.message)) });
      if (cb.action === "settlement-reminder") return json(await settlementReminder()); // Monday transfer reminder
      if (cb.action === "returns-sync") return json(await returnsSync()); // website return requests, every 5 minutes
      if (cb.action === "push") return json(await push()); // live sync: a database trigger calls this on every stock change made in the app
      if (cb.action === "fulfill-order" && cb.orderId) return json(await fulfillOrder(String(cb.orderId), cb.tracking ?? {}));
      const fx = await updateRate().catch((e) => ({ error: String(e) }));
      const hooks = await setup().catch((e) => ({ error: String(e) })); // re-creates any webhook Shopify removed
      return json({ ...(await daily()), fx, hooks });
    }

    const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
    const { data: user } = await admin.auth.getUser(jwt);
    if (!user?.user) return json({ error: "sign in required" }, 401);

    const body = await req.json().catch(() => ({ action: "" }));
    const action = body.action;
    // shipping-only accounts just print labels; they cannot run syncs or manage anything
    if (user.user.app_metadata?.role === "shipping") return json({ error: "not allowed for this account" }, 403);
    if (action === "fx") return json(await updateRate(!!body.reset));
    if (action === "push") return json(await push());
    if (action === "pull") return json({ push: await push(), pull: await pull() });
    if (action === "orders") return json(await syncOrdersAndCustomers(!!body.full));
    if (action === "all") return json({ push: await push(), pull: await pull(), orders: await syncOrdersAndCustomers(), webhooks: await setup() });
    if (action === "setup") return json(await setup());
    if (typeof action === "string" && action.startsWith("team-")) return json(await teamAction(user.user, body));
    if (action === "create-order") return json(await createOfflineOrder(body.sale));
    if (action === "scopes") return json({ scopes: await accessScopes() });
    if (action === "stock-check") return json(await stockCheck());
    if (action === "fulfill-order") return json(await fulfillOrder(String(body.orderId), body.tracking ?? {}));
    if (action === "mark-paid") return json(await markOrderPaid(String(body.orderId)));
    if (action === "nok-status") return json({ nok: await nokStatus(), bosta: await bostaStatus() });
    if (action === "bosta-create") return json(await bostaCreate(body.shipment));
    if (action === "bosta-area") return json(await bostaArea(String(body.text ?? ""), String(body.province ?? "")));
    if (action === "bosta-cities") return json((await bostaCities()).map((c: any) => ({ id: c._id, name: c.name })));
    if (action === "bosta-districts") return json((await bostaDistricts(String(body.cityId))).map((d: any) => ({ id: d.districtId, name: d.districtName === d.zoneName ? d.districtName : `${d.districtName} (${d.zoneName})` })));
    if (action === "nok-governorates") return json((await nokApi("/governorates/")).results ?? []);
    if (action === "nok-zones") return json(await nokZones(Number(body.governorateId)));
    if (action === "nok-create") return json(await nokCreate(body.shipment).catch(async (e) => { await nokIssue(`Create shipment for ${body.shipment?.orderName ?? "an order"} failed: ${String(e.message)}`, { order_name: body.shipment?.orderName, customer: body.shipment?.name }); throw e; }));
    if (action === "nok-remove") return json(await nokRemoveFromPickup(String(body.awb)).catch(async (e) => { await nokIssue(`Remove AWB ${body.awb} from the pickup failed: ${String(e.message)}`); throw e; }));
    if (action === "nok-awb") return json({ pdf: await nokAwbPdf(Number(body.shipmentId)) });
    if (action === "returns-sync") return json(await returnsSync());
    if (action === "return-status") return json(await returnStatus(String(body.id), String(body.status)));
    if (action === "delete-product") return json(await deleteProduct(String(body.productId))); // the app asks the owner to confirm first
    if (action === "publish-product") return json(await publishProduct(String(body.productId))); // owner's own tap on "Push to live", confirmed in the app
    return json({ error: "unknown action" }, 400);
  } catch (e) {
    console.error(e);
    return json({ error: String((e as Error).message ?? e) }, 500);
  }
});
