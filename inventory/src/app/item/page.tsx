"use client";

import { ask, askText } from "@/components/Dialog";
import { useSaved } from "@/lib/useSaved";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { shopify } from "@/lib/sync";
import { Suspense, useEffect, useState } from "react";
import { useLiveQuery } from "dexie-react-hooks";
import { bagList, db, isHidden, PLASTIC_BAGS, supplierLink, websiteLink, type Product, type Reason, type Variant } from "@/lib/db";
import { newBarcode, reasonLabel, saveProduct, saveVariant, setSetting, variantLabel } from "@/lib/stock";
import { pending, pendingDelta, usePending } from "@/lib/pending";
import CostRow from "@/components/CostRow";
import ProductStats from "@/components/ProductStats";
import { colourOf } from "@/lib/lines";
import { AdjustSheet, Header, Labeled, Stepper, Thumb, timeAgo, Toast } from "@/components/ui";
import { PrintIcon } from "@/components/Icons";

const TYPES = ["Dresses", "Tops", "Bottoms", "Vests", "Jackets", "Matching Set", "Beach Set", "Accessories", "Bags", "Shoes"];

const SELECT = "min-h-11 rounded-xl bg-surface px-3 text-[16px] font-semibold ring-1 ring-line ring-inset";

/** Bag and the numbered plastic bag inside it. Unlinking asks first. */
function Storage({ product }: { product: Product }) {
  const max = useLiveQuery(async () => ((await db.settings.get("plastic_bags"))?.value ?? {}) as Record<string, number>, [], {} as Record<string, number>);
  const bagCount = useLiveQuery(async () => (await db.settings.get("bag_count"))?.value, [], 8);
  const bag = product.location ?? "";
  // other places already in use (e.g. "Grey Adidas backpack") are offered too
  const places = useLiveQuery(async () => [...new Set((await db.products.toArray()).map((p) => p.location).filter(Boolean) as string[])], [], [] as string[]);
  const bags = bagList(bagCount);
  for (const b of [...places, bag]) if (b && !bags.includes(b)) bags.push(b);
  const count = Math.max(PLASTIC_BAGS, (bag && max[bag]) || 0, product.plastic_bag ?? 0);

  async function setBag(next: string) {
    if (next === bag) return;
    if (next === "other") {
      const name = (await askText("Name of the place (e.g. Grey Adidas backpack)", ""))?.trim();
      if (name) await setBag(name);
      return;
    }
    if (next === "more") {
      const extra = Number(await askText(`How many bags to add? (now Bag 1-${bagList(bagCount).length})`, "1"));
      if (Number.isFinite(extra) && extra >= 1) await setSetting("bag_count", bagList(bagCount).length + Math.floor(extra));
      return;
    }
    if (next && product.plastic_bag && !(await ask(`Move ${product.title} to ${next}? It will be unlinked from plastic bag ${product.plastic_bag} in ${bag}.`))) return;
    if (!next && !(await ask(`Unlink ${product.title} from ${bag}${product.plastic_bag ? ` (plastic bag ${product.plastic_bag})` : ""}?`))) return;
    // a plastic bag number belongs to its bag, so it is cleared when the bag changes
    void saveProduct({ ...product, location: next || null, plastic_bag: null });
    // pieces counted in the old bag no longer say anything about the new one
    for (const v of await db.variants.where("product_id").equals(product.id).toArray()) if (v.in_bag != null) await saveVariant({ ...v, in_bag: null });
  }

  async function setPlastic(value: string) {
    if (value === "more") {
      const extra = Number(await askText(`How many plastic bags to add to ${bag}? (now 1-${count})`, "5"));
      if (!Number.isFinite(extra) || extra < 1) return;
      const n = count + Math.floor(extra);
      await setSetting("plastic_bags", { ...max, [bag]: n });
      return;
    }
    if (!value) {
      if (!product.plastic_bag || !(await ask(`Unlink ${product.title} from plastic bag ${product.plastic_bag} in ${bag}?`))) return;
      return void saveProduct({ ...product, plastic_bag: null });
    }
    void saveProduct({ ...product, plastic_bag: Number(value) });
  }

  return (
    <div className="mt-3 space-y-2 text-sm">
      <label className="flex items-center gap-2">
        <span className="w-20 shrink-0 text-taupe">Stored in</span>
        <select className={SELECT} value={bag} onChange={(e) => void setBag(e.target.value)} aria-label="Where this product is stored">
          <option value="">Not set</option>
          {bags.map((b) => <option key={b}>{b}</option>)}
          <option value="more">+ Add more</option>
          <option value="other">+ Other place</option>
        </select>
      </label>
      {bag && (
        <div className="flex items-center gap-2">
          <label className="flex items-center gap-2">
            <span className="w-20 shrink-0 text-taupe">Plastic bag</span>
            <select className={SELECT} value={product.plastic_bag ?? ""} onChange={(e) => void setPlastic(e.target.value)} aria-label={`Plastic bag in ${bag}`}>
              <option value="">Not set</option>
              {Array.from({ length: count }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
              <option value="more">+ Add more</option>
            </select>
          </label>
          {product.plastic_bag != null && (
            <button className="min-h-11 px-2 text-[13px] font-medium text-caramel" onClick={() => void setPlastic("")}>Unlink</button>
          )}
        </div>
      )}
    </div>
  );
}

/** How many of this size are in the product's bag and how many are kept elsewhere. Only where it is; stock is untouched. */
function BagCount({ product, v }: { product: Product; v: Variant }) {
  const own = !!v.location;
  const bag = v.location ?? product.location, pb = own ? v.plastic_bag : product.plastic_bag;
  const place = [bag, pb ? `plastic bag ${pb}` : null].filter(Boolean).join(" · ");
  const qty = Math.max(0, v.quantity);
  async function set() {
    const raw = await askText(`How many ${variantLabel(v.title)} are in ${place}? (stock stays ${qty})`, String(v.in_bag ?? qty));
    if (raw == null || raw.trim() === "") return;
    const n = Math.floor(Number(raw));
    if (!Number.isFinite(n) || n < 0) return;
    await saveVariant({ ...v, in_bag: n });
  }
  const inBag = v.in_bag;
  const out = inBag == null ? 0 : Math.max(0, qty - inBag);
  return (
    <button onClick={() => void set()} className="mt-1 block text-left text-xs" aria-label={`Set how many ${variantLabel(v.title)} are in ${place}`}>
      {inBag == null ? (
        <span className="font-medium text-caramel">In the bag: not counted, tap to set</span>
      ) : (
        <>
          <span className="font-medium text-success">{inBag} in {own ? place : "the bag"}</span>
          {out > 0 && <span className="font-medium text-danger"> · {out} not in the bag</span>}
          {inBag > qty && <span className="font-medium text-danger"> · more than in stock</span>}
        </>
      )}
    </button>
  );
}

function Item() {
  const params = useSearchParams();
  const rawId = params.get("id") ?? "";
  // the beige-only "Bohemian Desert Maxi Skirt - Beige" is the same skirt as the 3-colour one: open that on Beige
  const alias = useLiveQuery(async () => {
    const p = await db.products.get(rawId);
    if (!p || !/^bohemian desert maxi skirt - beige$/i.test(p.title)) return null;
    const main = await db.products.filter((x) => /white, black & beige/i.test(x.title) && !x.archived).first();
    return main?.id ?? null;
  }, [rawId]);
  const id = alias ?? rawId;
  const [colour, setColour] = useSaved<string>(`item-colour-${params.get("id") ?? ""}`, "all", params.get("colour"), "session");
  useEffect(() => {
    if (alias) setColour("Beige");
  }, [alias]);
  const product = useLiveQuery(() => db.products.get(id), [id]);
  const rate = useLiveQuery(async () => Number((await db.settings.get("sar_to_egp"))?.value ?? 13) || 13, [], 13);
  const variants = useLiveQuery(() => db.variants.where("product_id").equals(id).toArray(), [id], []);
  const moves = useLiveQuery(
    async () => {
      const ids = variants.map((v) => v.id);
      if (!ids.length) return [];
      return (await db.movements.where("variant_id").anyOf(ids).toArray()).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, 30);
    },
    [variants],
    [],
  );
  const [sheet, setSheet] = useState<{ v: Variant; r: Reason } | null>(null);
  const [edit, setEdit] = useState<Variant | "new" | "product" | null>(null);
  const [showHistory, setShowHistory] = useSaved<boolean>("item-history", false);
  const [toast, setToast] = useState<string | null>(null);
  const pend = usePending();
  const router = useRouter();
  const [deleting, setDeleting] = useState(false);
  const [publishing, setPublishing] = useState(false);

  async function publish() {
    if (!product || !(await ask(`Push "${product.title}" live on the website now?`, { ok: "Push live" }))) return;
    setPublishing(true);
    try {
      const r = await shopify("publish-product", { productId: product.id });
      await db.products.update(product.id, { status: "ACTIVE", online: true, handle: (r.handle as string) ?? product.handle });
      setToast("It is live on the website");
    } catch (e) {
      setToast(`Could not push it live: ${(e as Error).message}`);
    } finally {
      setPublishing(false);
    }
  }

  async function remove() {
    if (!product) return;
    const stock = variants.filter((v) => !v.archived).reduce((s, v) => s + Math.max(0, v.quantity), 0);
    const msg = `Delete "${product.title}" from Shopify and the app?${stock ? ` It still has ${stock} ${stock === 1 ? "piece" : "pieces"} in stock.` : ""}\n\nThis cannot be undone. Past orders and sales stay.`;
    if (!(await ask(msg, { ok: "Delete", danger: true }))) return;
    setDeleting(true);
    try {
      await shopify("delete-product", { productId: product.id });
      await db.transaction("rw", db.products, db.variants, async () => {
        await db.products.update(product.id, { archived: true, status: "ARCHIVED" });
        await db.variants.where("product_id").equals(product.id).modify({ archived: true });
      });
      router.replace("/items");
    } catch (e) {
      setToast(`Could not delete: ${(e as Error).message}`);
      setDeleting(false);
    }
  }

  if (product === undefined) return <Header title="" back="/items" />;
  if (!product) return (<><Header title="Not found" back="/items" /><p className="p-4 text-sm text-taupe">This item is not on this phone.</p></>);

  const colours = [...new Set(variants.filter((v) => !v.archived).map((v) => colourOf(v.title)).filter(Boolean) as string[])];
  const multi = colours.length > 1;
  const inColour = (v: Variant) => !multi || colour === "all" || colourOf(v.title)?.toLowerCase() === colour.toLowerCase();
  const live = variants.filter((v) => !v.archived && inColour(v));
  const total = live.reduce((s, v) => s + v.quantity, 0);

  function quick(v: Variant, delta: number) {
    // not saved yet: the Save bar at the bottom confirms it
    pending.addStock(v.id, delta, delta > 0 ? "receive" : "sale");
  }

  return (
    <>
      <Header
        title={live[0]?.sku ?? variants.find((v) => v.sku)?.sku ?? "Item"}
        back="/items"
        right={
          <button onClick={() => setShowHistory(true)} className="flex h-10 w-10 items-center justify-center rounded-full text-taupe active:bg-sand" aria-label="Stock history">
            <svg viewBox="0 0 24 24" className="h-[22px] w-[22px]" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>
          </button>
        }
      />
      <main className="space-y-5 p-4 lg:grid lg:grid-cols-2 lg:items-start lg:gap-6 lg:space-y-0">
        <div className="space-y-5">
        <div className="flex gap-4">
          <Thumb src={(multi && colour !== "all" ? live.find((v) => v.image_url)?.image_url : null) ?? product.image_url} size={96} zoom={product.images?.length ? product.images : true} />
          <div className="min-w-0 flex-1">
            <h2 className="text-[17px] leading-snug font-semibold">{product.title}</h2>
            <p className="text-sm text-taupe">{product.product_type ?? "No type"}{live[0]?.sku ? ` · ${live[0].sku}` : ""}</p>
            <p className="mt-2 text-3xl font-semibold">{total}</p>
            <p className="text-sm text-taupe">{total === 1 ? "piece" : "pieces"} in stock</p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button className="btn-light px-3 py-2" onClick={() => setEdit("product")}>Edit</button>
              <Link className="btn-light px-3 py-2" href={`/labels?product=${product.id}`}>
                <PrintIcon className="h-4 w-4" /> Stickers
              </Link>
              {supplierLink(product) ? (
                <a className="btn-light px-3 py-2" href={supplierLink(product)!} target="_blank" rel="noreferrer noopener">
                  Shein
                </a>
              ) : (
                <button className="btn-light px-3 py-2 text-taupe" onClick={() => setEdit("product")}>+ Shein link</button>
              )}
              {isHidden(product) && (
                <span className="inline-flex min-h-11 items-center rounded-xl bg-sand px-3 text-sm font-semibold text-taupe">
                  {product.status === "DRAFT" ? "Draft, not on the website yet" : "Hidden, not on the website"}
                </span>
              )}
              {isHidden(product) && (
                <button className="btn-dark px-3 py-2" disabled={publishing} onClick={() => void publish()}>
                  {publishing ? "Publishing..." : "Push to live"}
                </button>
              )}
              {websiteLink(product) && (
                <a className="btn-light px-3 py-2" href={websiteLink(product)!} target="_blank" rel="noreferrer noopener">
                  Website
                </a>
              )}
              <button className="btn-light px-3 py-2 text-red-700" disabled={deleting} onClick={() => void remove()}>
                {deleting ? "Deleting..." : "Delete"}
              </button>
            </div>
            {/* nothing to store when sold out; the bag is kept and shows again once stock is added */}
            {variants.some((v) => !v.archived && v.quantity > 0) && <Storage product={product} />}
          </div>
        </div>

        {multi && (
          <div className="seg" style={{ gridTemplateColumns: `repeat(${colours.length + 1}, minmax(0, 1fr))` }}>
            {["all", ...colours].map((c) => (
              <button key={c} onClick={() => setColour(c)} className={`seg-btn ${colour.toLowerCase() === c.toLowerCase() ? "seg-on" : ""}`}>
                {c === "all" ? "All colours" : c}
              </button>
            ))}
          </div>
        )}

        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">Sizes{multi && colour !== "all" ? ` · ${colour}` : ""}</h2>
            <span className="text-xs text-taupe">New sizes come from Shopify</span>
          </div>
          <ul className="card divide-y divide-line">
            {live.map((v) => (
              <li key={v.id} className="flex items-center gap-3 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <button className="block w-full text-left" onClick={() => setEdit(v)}>
                    <p className="font-medium">{variantLabel(v.title)}</p>
                    <p className="text-xs text-taupe">
                      {v.sku ? `SKU ${v.sku}` : "No SKU"}
                      {v.price != null && ` · ${v.price} EGP`}
                    </p>
                  </button>
                  {(product.location || v.location) && <BagCount product={product} v={v} />}
                </div>
                <Stepper value={v.quantity + pendingDelta(pend, v.id)} highlight={!!pendingDelta(pend, v.id)} label={variantLabel(v.title)} onChange={(d) => quick(v, d)} />
                <button onClick={() => setSheet({ v, r: "count" })} className="-my-2 -mr-2 min-h-11 px-2 text-[13px] font-medium text-caramel" aria-label={`Count or record a reason for ${variantLabel(v.title)}`}>
                  More
                </button>
              </li>
            ))}
            {live.length === 0 && <li className="p-4 text-sm text-taupe">No sizes yet.</li>}
          </ul>
          <p className="mt-2 text-xs text-taupe">Tap More to count or record a reason. Tap a size to edit its price or SKU.</p>
        </section>

        <ProductStats product={product} variants={variants} colour={multi ? colour : "all"} />

        <section>
          <div className="mb-2 flex items-center justify-between">
            <h2 className="font-semibold">Purchase price</h2>
            <span className="text-xs text-taupe">1 SAR = {rate} EGP</span>
          </div>
          <div className="card divide-y divide-line">
            {live.map((v) => <CostRow key={v.id} v={v} rate={rate} />)}
          </div>
          <p className="mt-2 text-xs text-taupe">Switch EGP / SAR to see the price in either. Changes wait for Save.</p>
        </section>

        <SellPrice variants={live} />

        <SkuByColour variants={live} />
        </div>

      </main>

      {showHistory && (
        <Sheet title="Stock history" onClose={() => setShowHistory(false)}>
          <ul className="card divide-y divide-line">
              {moves.map((m) => {
                const v = variants.find((x) => x.id === m.variant_id);
                return (
                  <li key={m.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                    <span className={`w-10 text-right font-semibold ${m.delta > 0 ? "text-emerald-700" : "text-red-700"}`}>{m.delta > 0 ? `+${m.delta}` : m.delta}</span>
                    <div className="min-w-0 flex-1">
                      <p>{reasonLabel(m.reason)} · {v ? variantLabel(v.title) : ""}</p>
                      <p className="truncate text-xs text-taupe">{timeAgo(m.created_at)}{m.note ? ` · ${m.note}` : ""}{m.pending ? " · waiting to sync" : ""}</p>
                    </div>
                  </li>
                );
              })}
              {moves.length === 0 && <li className="p-4 text-sm text-taupe">No changes recorded yet.</li>}
            </ul>
        </Sheet>
      )}
      {sheet && <AdjustSheet variant={variants.find((v) => v.id === sheet.v.id) ?? sheet.v} product={product} initialReason={sheet.r} onClose={() => setSheet(null)} />}
      {edit === "product" && <ProductForm product={product} onClose={() => setEdit(null)} />}
      {edit && edit !== "product" && <VariantForm productId={product.id} variant={edit === "new" ? null : edit} onClose={() => setEdit(null)} />}
      <Toast msg={toast} />
    </>
  );
}

/** Selling price (one for all sizes). Saving sends it to the Shopify website within seconds. */
function SellPrice({ variants }: { variants: Variant[] }) {
  const prices = [...new Set(variants.map((v) => v.price).filter((p): p is number => p != null))];
  const current = prices.length === 1 ? String(prices[0]) : "";
  const [text, setText] = useState(current);
  const [touched, setTouched] = useState(false);
  const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
  useEffect(() => {
    if (!touched) setText(current);
  }, [current, touched]);
  if (!variants.length) return null;
  const n = Number(text);
  const valid = text.trim() !== "" && n > 0;
  const changed = valid && variants.some((v) => v.price !== n);
  async function save() {
    if (!changed) return;
    if (!(await ask(`Change the selling price to ${n.toLocaleString("en-US")} EGP for all sizes? It updates the website straight away.`))) return;
    setState("saving");
    for (const v of variants) if (v.price !== n) await saveVariant({ ...v, price: n });
    setTouched(false);
    setState("saved");
    setTimeout(() => setState("idle"), 1800);
  }
  return (
    <section>
      <div className="mb-2 flex items-center justify-between">
        <h2 className="font-semibold">Selling price</h2>
        <span className="text-xs text-taupe">{prices.length > 1 ? `Sizes differ: ${prices.map((p) => p.toLocaleString("en-US")).join(" / ")} EGP` : "Same for all sizes"}</span>
      </div>
      <div className="card flex items-center gap-2 p-3">
        <input className="field flex-1 py-2 text-right text-lg" inputMode="decimal" value={text} placeholder="Price" onChange={(e) => { setText(e.target.value.replace(/[^\d.]/g, "")); setTouched(true); }} />
        <span className="text-sm font-semibold text-taupe">EGP</span>
        <button className="btn-dark px-5" disabled={!changed || state === "saving"} onClick={() => void save()}>{state === "saving" ? "Saving" : state === "saved" ? "Saved" : "Save"}</button>
      </div>
      <p className="mt-2 text-xs text-taupe">Saving updates the price on the website within seconds.</p>
    </section>
  );
}

/** One SKU per product, shared by every size and colour; stickers print the size / colour. */
function SkuByColour({ variants }: { variants: Variant[] }) {
  const current = variants.find((v) => v.sku)?.sku ?? "";
  const [sku, setSku] = useState(current);
  const [touched, setTouched] = useState(false);
  const [saved, setSaved] = useState(false);
  // sizes load after the first render: show the saved SKU unless the user is typing
  useEffect(() => {
    if (!touched) setSku(current);
  }, [current, touched]);
  if (!variants.length) return null;
  async function save() {
    const next = sku.trim().toUpperCase() || null;
    for (const v of variants) if ((v.sku ?? null) !== next) await saveVariant({ ...v, sku: next });
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  }
  return (
    <section className="card space-y-3 p-4">
      <div>
        <h2 className="font-semibold">SKU</h2>
        <p className="text-xs text-taupe">One SKU for the whole product. Stickers add the size and colour.</p>
      </div>
      <div className="flex gap-2">
        <input className="field py-2" value={sku} onChange={(e) => { setSku(e.target.value); setTouched(true); }} autoCapitalize="characters" placeholder="e.g. D-104" />
        <button className="btn-dark px-5" onClick={save}>{saved ? "Saved" : "Save"}</button>
      </div>
    </section>
  );
}

function Sheet({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-40 flex items-end bg-black/40 lg:items-center lg:justify-center" onClick={onClose}>
      <div className="pb-safe mx-auto max-h-[90dvh] w-full max-w-xl overflow-y-auto rounded-t-[20px] bg-canvas p-5 lg:max-w-md lg:rounded-[20px] lg:shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <h2 className="mb-4 text-lg font-semibold">{title}</h2>
        {children}
      </div>
    </div>
  );
}

function ProductForm({ product, onClose }: { product: Product; onClose: () => void }) {
  const [title, setTitle] = useState(product.title);
  const [type, setType] = useState(product.product_type ?? "");
  const [image, setImage] = useState(product.image_url ?? "");
  const [shein, setShein] = useState(product.supplier_url ?? product.supplier_sku ?? "");
  async function save(archived = false) {
    const link = shein.trim();
    const isUrl = /^https?:\/\//i.test(link);
    await saveProduct({
      ...product,
      title: title.trim() || product.title,
      product_type: type || null,
      image_url: image.trim() || null,
      supplier_url: isUrl ? link.replace(/^http:/i, "https:") : null,
      supplier_sku: isUrl ? product.supplier_sku ?? null : link || null,
      archived,
    });
    onClose();
  }
  return (
    <Sheet title="Edit item" onClose={onClose}>
      <div className="space-y-3">
        <label className="block text-sm">
          <span className="text-taupe">Name</span>
          <input className="field mt-1" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Name" />
        </label>
        <label className="block text-sm">
          <span className="text-taupe">Type</span>
          <select className="field mt-1" value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Choose a type</option>
            {TYPES.map((t) => <option key={t}>{t}</option>)}
          </select>
        </label>
        {/* photos come from Shopify; the link stays as it is */}
        <input type="hidden" value={image} onChange={(e) => setImage(e.target.value)} />
        <label className="block text-sm">
          <span className="text-taupe">Shein link or Shein SKU</span>
          <input className="field mt-1" dir="ltr" value={shein} onChange={(e) => setShein(e.target.value)} placeholder="https://ar.shein.com/... or sz2403056386576003" />
        </label>
        <div className="grid grid-cols-2 gap-2 pt-2">
          <button className="btn-light text-red-700" onClick={async () => (await ask("Hide this item from the app? You can ask to restore it later.", { ok: "Hide", danger: true })) && save(true)}>Hide item</button>
          <button className="btn-dark" onClick={() => save()}>Save</button>
        </div>
      </div>
    </Sheet>
  );
}

function VariantForm({ productId, variant, onClose }: { productId: string; variant: Variant | null; onClose: () => void }) {
  const [title, setTitle] = useState(variant ? variantLabel(variant.title) : "");
  const [price, setPrice] = useState(variant?.price != null ? String(variant.price) : "");
  const [barcode, setBarcode] = useState(variant?.barcode ?? newBarcode());
  const [sku, setSku] = useState(variant?.sku ?? "");
  const [cost, setCost] = useState(variant?.cost != null ? String(variant.cost) : "");
  const [cur, setCur] = useState<"EGP" | "SAR">(variant?.cost_currency ?? "EGP");
  const [low, setLow] = useState(String(variant?.low_stock_at ?? 0));
  const [qty, setQty] = useState("0");
  const [err, setErr] = useState<string | null>(null);

  async function save(archived = false) {
    try {
      await saveVariant(
        {
          id: variant?.id ?? crypto.randomUUID(),
          product_id: productId,
          title: title.trim() === "One size" || !title.trim() ? "Default Title" : title.trim(),
          price: price ? Number(price) : null,
          barcode: barcode.trim().toUpperCase(),
          sku: sku.trim() || null,
          cost: cost.trim() === "" ? null : Number(cost),
          cost_currency: cur,
          shopify_variant_id: variant?.shopify_variant_id ?? null,
          low_stock_at: Math.max(0, parseInt(low || "0", 10)),
          archived,
        },
        variant ? 0 : parseInt(qty || "0", 10),
      );
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    }
  }

  return (
    <Sheet title={variant ? "Edit size" : "Add size"} onClose={onClose}>
      <div className="space-y-3">
        <Labeled label="Size"><input className="field" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Medium" /></Labeled>
        <Labeled label="Price (EGP)"><input className="field" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} /></Labeled>
        <Labeled label="Barcode"><input className="field" value={barcode} onChange={(e) => setBarcode(e.target.value)} autoCapitalize="characters" /></Labeled>
        <Labeled label="SKU"><input className="field" value={sku} onChange={(e) => setSku(e.target.value)} autoCapitalize="characters" placeholder="e.g. D-104" /></Labeled>
        <Labeled label="Cost price (what you paid)">
          <div className="flex gap-2">
            <input className="field" inputMode="decimal" value={cost} onChange={(e) => setCost(e.target.value)} />
            <select className="rounded-xl border border-line bg-white px-3" value={cur} onChange={(e) => setCur(e.target.value as "EGP" | "SAR")}>
              <option>EGP</option>
              <option>SAR</option>
            </select>
          </div>
        </Labeled>
        <Labeled label="Warn when stock is at or below"><input className="field" inputMode="numeric" value={low} onChange={(e) => setLow(e.target.value)} /></Labeled>
        {!variant && <Labeled label="Opening stock"><input className="field" inputMode="numeric" value={qty} onChange={(e) => setQty(e.target.value)} /></Labeled>}
        {err && <p className="text-sm text-red-600">{err}</p>}
        <div className="grid grid-cols-2 gap-2 pt-2">
          {variant ? (
            <button className="btn-light text-red-700" onClick={async () => (await ask("Hide this size?", { ok: "Hide", danger: true })) && save(true)}>Hide size</button>
          ) : (
            <button className="btn-light" onClick={onClose}>Cancel</button>
          )}
          <button className="btn-dark" onClick={() => save()}>Save</button>
        </div>
      </div>
    </Sheet>
  );
}

export default function ItemPage() {
  return (
    <Suspense>
      <Item />
    </Suspense>
  );
}
