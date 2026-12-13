// Bosta shows "Exception" when a delivery run fails; this reads Bosta's reason (e.g. "Cancellation - product issue" = refused)
// into shipments.nok_location so the app can say what happened, and alerts once per new reason. Cron hourly.
// Also saves Bosta's real money figures (wallet.cashCycle) into shipments.bosta_wallet once the cash is deposited.
// Audit (hourly): for every open shipment, Bosta's own state is saved in shipments.bosta_state
// {value, masked, returning, canceled_at, attempts, last_exception, checked_at}; the app uses it for "Refused · coming back"
// and attempts, and a "Bosta audit" alert pops when the app's reading disagrees with Bosta.
// A missing shipping label is downloaded again here.
// While Bosta waits for the owner to choose (return or try again), a "Bosta: waiting for your decision" alert pops once an hour.
// Health check (every 3 hours, body {"mode":"health"}, cron sask-bosta-health): compares every Bosta shipment with Bosta and
// Shopify, fixes what it safely can (status / Bosta state / Shopify shipped flag) and pops one "Bosta check" alert listing
// anything still wrong. Also checks the money: refreshes Bosta's per-order wallet figures (14 days), flags stale COD, FlexShip
// refusals without the 85, orders delivered/returned 3+ days without a deposit. Last result in app_settings "bosta_health".
// Every exception is also kept in shipments.exceptions [{at, reason, kind}] so history survives after the shipment moves on.
import { createClient } from "jsr:@supabase/supabase-js@2";

const CRON_SECRET = Deno.env.get("CRON_SECRET") ?? "";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const kindOf = (r: string) =>
  /cancel|refus|reject|product issue|don.?t want|not interested|changed (her|his) mind/i.test(r) ? "refused"
  : /reschedul|postpon|another day|later|next day|tomorrow/i.test(r) ? "rescheduled"
  : /no answer|not answering|unreachable|phone (is )?(off|closed)|not available|didn.?t answer/i.test(r) ? "no_answer"
  : /address|wrong|incomplete|location/i.test(r) ? "address" : "other";
type Ex = { at: string; reason: string; kind: string };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

const SHOP = (Deno.env.get("SHOPIFY_SHOP") ?? "").replace(/\.myshopify\.com$/, "").replace(/^https?:\/\//, "");
async function shopifyGql(query: string, variables: Record<string, unknown> = {}) {
  const t = await fetch(`https://${SHOP}.myshopify.com/admin/oauth/access_token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: Deno.env.get("SHOPIFY_CLIENT_ID") ?? "", client_secret: Deno.env.get("SHOPIFY_CLIENT_SECRET") ?? "" }) });
  if (!t.ok) throw new Error(`Shopify login failed (${t.status})`);
  const tok = (await t.json()).access_token;
  const r = await fetch(`https://${SHOP}.myshopify.com/admin/api/2026-10/graphql.json`, { method: "POST", headers: { "content-type": "application/json", "X-Shopify-Access-Token": tok }, body: JSON.stringify({ query, variables }) });
  const b = await r.json().catch(() => ({}));
  if (!r.ok || b.errors) throw new Error(`Shopify: ${JSON.stringify(b.errors ?? b).slice(0, 200)}`);
  return b.data;
}
const appStatus = (st: string, current: string) => {
  const n = st.toLowerCase();
  if (/ready to return|returned|return/.test(n)) return "returned";
  if (/\bdelivered\b/.test(n) && !/out for|undeliver|ready for/.test(n)) return "delivered";
  if (/out for delivery|transit|ready for delivery|hub|picked|warehouse|exception/.test(n)) return "picked_up";
  return current;
};

/** Every 3 hours: Bosta vs app vs Shopify for every Bosta shipment; fix what is safe, alert the rest. */
async function health() {
  const fixed: string[] = [], issues: string[] = [];
  const { data: rows, error } = await admin.from("shipments")
    .select("id, order_id, order_name, tracking, status, nok_status, nok_checked_at, bosta_state, awb_path, shopify_fulfilled, created_at, updated_at, recipient, cod_amount, bosta_wallet")
    .ilike("courier", "bosta%").neq("status", "cancelled").gte("created_at", new Date(Date.now() - 45 * 864e5).toISOString());
  if (error) throw error;
  const H = 3600_000, now = Date.now();
  // 4. money (settlement): Bosta's per-order wallet figures vs the real cash, so Settlement keeps matching the Bosta wallet
  for (const r of rows ?? []) {
    const name = r.order_name ?? r.tracking;
    const w = r.bosta_wallet;
    const delivered = /^delivered/i.test(String(r.nok_status ?? ""));
    const done = delivered || /return/i.test(String(r.nok_status ?? "")) || r.status === "returned";
    const age = now - new Date(r.updated_at ?? r.created_at).getTime();
    if (!done && !w?.deposited_at) continue;
    if (w?.deposited_at && now - new Date(w.deposited_at).getTime() > 14 * 864e5) continue;
    // re-read Bosta's record: any later edit in Bosta (COD, fees, deposit) is copied into the app
    const g = await bosta(`/deliveries/business/${encodeURIComponent(r.tracking)}`);
    if (g.status === 200 && g.body?.data) {
      const m = bostaMoney(g.body.data), bs0 = r.bosta_state ?? {};
      if (m.cod !== bs0.cod || m.cod_log !== bs0.cod_log || m.shipment_fees !== bs0.shipment_fees) {
        await admin.from("shipments").update({ bosta_state: { ...bs0, ...m } }).eq("id", r.id);
        if (bs0.shipment_fees != null || bs0.cod != null) fixed.push(`${name}: Bosta COD / fees updated`);
      }
    }
    if (!w?.deposited_at) {
      if (done && age > 3 * 864e5) issues.push(`${name}: ${delivered ? "delivered" : "returned"} over 3 days ago but Bosta has not put it in the wallet yet`);
      continue;
    }
    const c = g.status === 200 ? g.body?.data?.wallet?.cashCycle : null;
    let cur = w;
    if (c && typeof c === "object") {
      const nw: Record<string, unknown> = { ...w };
      let diff = false;
      for (const k of ["cod", "bosta_fees", "shipping_fees", "bundle_discount", "collection_fees", "insurance_fees", "opening_package_fees", "flex_ship_fees", "cod_fees", "vat", "deposited_amt", "total_amount"]) {
        if (c[k] == null) continue;
        if (Number(c[k]) !== Number(w[k] ?? NaN)) diff = true;
        nw[k] = Number(c[k]);
      }
      if (diff) { await admin.from("shipments").update({ bosta_wallet: nw }).eq("id", r.id); fixed.push(`${name}: Bosta money figures refreshed`); cur = nw; }
    }
    const total = Number(cur.total_amount ?? 0), cod = Number(r.cod_amount ?? 0);
    if (now - new Date(w.deposited_at).getTime() > 3 * 864e5) continue; // flag each order once, in its first days
    // the app uses the COD for delivered orders whose wallet record says less (stale cod); flag it so it can be checked against the wallet
    const bcod = Number(r.bosta_state?.cod_log ?? 0);
    if (delivered && bcod > 0 && total < bcod) issues.push(`${name}: Bosta's wallet record shows ${total} collected but Bosta's COD is ${bcod} (app uses ${bcod}; check the Bosta wallet)`);
    if (cod && bcod && cod !== bcod) issues.push(`${name}: COD in Bosta is ${bcod}, in the order ${cod}`);
    // FlexShip: the customer who refuses pays 85 into the wallet; deposited_amt leaves it out, the app adds it back
    if (Number(cur.flex_ship_fees ?? 0) > 0 && total < 85) issues.push(`${name}: FlexShip refusal but Bosta shows ${total} paid by the customer instead of 85`);
    if (Math.abs(Number(cur.bosta_fees ?? 0)) > 100) issues.push(`${name}: unusually high Bosta fees (${cur.bosta_fees})`);
  }
  // wallet total the app expects (same formula as Settlement), saved for reference
  const walletTotal = Math.round((rows ?? []).filter((r) => r.bosta_wallet?.deposited_at).reduce((t, r) => {
    const w = r.bosta_wallet, del = /^delivered/i.test(String(r.nok_status ?? ""));
    const collected = Number(w.total_amount ?? 0) > 0 ? Number(w.total_amount) : del ? Number(r.bosta_state?.cod_log ?? 0) : 0;
    return t + collected - Number(w.bosta_fees ?? 0);
  }, 0) * 100) / 100;
  for (const r of rows ?? []) {
    const name = r.order_name ?? r.tracking;
    const open = ["ready", "picked_up"].includes(String(r.status));
    const recent = now - new Date(r.updated_at ?? r.created_at).getTime() < 10 * 864e5;
    if (!open && !recent) continue;
    // 1. app status vs Bosta's own record
    const g = await bosta(`/deliveries/business/${encodeURIComponent(r.tracking)}`);
    if (g.status !== 200 || !g.body?.data) { issues.push(`${name}: Bosta could not be read (${g.status})`); continue; }
    const d = g.body.data, st = d.state ?? {};
    const value = String(st.value ?? "");
    // Bosta sets deliveryTime also when a return is handed back to you: only the state value counts
    const delivered = /^delivered/i.test(value);
    const canceled = !!st.canceled;
    const want = delivered ? "delivered" : appStatus(value, String(r.status));
    const patch: Record<string, unknown> = {};
    if (value && value !== r.nok_status) { patch.nok_status = value; fixed.push(`${name}: status "${r.nok_status ?? "-"}" -> "${value}"`); }
    if (want !== r.status && r.status !== "returned") { patch.status = want; fixed.push(`${name}: app status ${r.status} -> ${want}`); }
    const bs = r.bosta_state ?? {};
    if (canceled && !bs.canceled_at) { patch.bosta_state = { ...bs, canceled_at: st.canceled.time ?? new Date().toISOString(), returning: !delivered, waiting: false, value }; fixed.push(`${name}: marked as coming back (cancelled in Bosta)`); }
    if (delivered && (bs.returning || bs.waiting)) { patch.bosta_state = { ...bs, delivered: true, returning: false, waiting: false, value }; fixed.push(`${name}: cleared old refused flag (delivered)`); }
    if (Object.keys(patch).length) { patch.updated_at = new Date().toISOString(); patch.nok_checked_at = patch.updated_at; await admin.from("shipments").update(patch).eq("id", r.id); }
    if (!open && !Object.keys(patch).length) continue;
    // 2. Shopify shipped flag
    if (r.order_id && !r.shopify_fulfilled) {
      try {
        const o = await shopifyGql(`query($id: ID!){ order(id: $id){ displayFulfillmentStatus cancelledAt } }`, { id: `gid://shopify/Order/${r.order_id}` });
        const fs = String(o?.order?.displayFulfillmentStatus ?? "");
        if (/^FULFILLED|PARTIALLY_FULFILLED/.test(fs)) { await admin.from("shipments").update({ shopify_fulfilled: true }).eq("id", r.id); fixed.push(`${name}: Shopify already shipped, app updated`); }
        else if (o?.order?.cancelledAt) issues.push(`${name}: order is cancelled in Shopify but has a Bosta shipment`);
        else if (now - new Date(r.created_at).getTime() > H) issues.push(`${name}: not marked shipped in Shopify`);
      } catch (e) { issues.push(`${name}: Shopify check failed (${String((e as Error).message).slice(0, 80)})`); }
    }
    // 3. things only the owner / Bosta can fix
    if (open && !r.awb_path && now - new Date(r.created_at).getTime() > 3 * H) issues.push(`${name}: no shipping label yet`);
    const last = [...(Array.isArray(d.timeline) ? d.timeline : [])].filter((t: { done?: boolean; date?: string }) => t.done && t.date).map((t: { date: string }) => new Date(t.date).getTime()).sort().at(-1);
    if (open && last && now - last > 5 * 864e5) issues.push(`${name}: no movement at Bosta for ${Math.floor((now - last) / 864e5)} days (${value})`);
    if (open && value === "Pickup requested" && now - new Date(r.created_at).getTime() > 48 * H) issues.push(`${name}: Bosta has not picked it up after 2 days`);
  }
  await admin.from("app_settings").upsert({ key: "bosta_health", value: { at: new Date().toISOString(), checked: rows?.length ?? 0, fixed, issues, wallet_total_45d: walletTotal } });
  // one alert per run, only for news (same issue list as last time = no new alert)
  if (fixed.length || issues.length) {
    const detail = [fixed.length ? `Fixed: ${fixed.join("; ")}` : "", issues.length ? `Needs a look: ${issues.join("; ")}` : ""].filter(Boolean).join(" · ").slice(0, 1500);
    const { data: prev } = await admin.from("wa_alerts").select("detail").eq("kind", "Bosta check").order("created_at", { ascending: false }).limit(1).maybeSingle();
    if (fixed.length || prev?.detail !== detail) await admin.from("wa_alerts").insert({ order_name: "Bosta check", kind: "Bosta check", detail });
  }
  return { checked: rows?.length ?? 0, fixed, issues };
}

/** Bosta's own money on a delivery: COD now, the last COD Bosta set (it zeroes cod once collected), and its fees before VAT. */
function bostaMoney(d: any) {
  let codLog: number | null = null;
  for (const l of Array.isArray(d?.log) ? d.log : []) {
    const v = l?.actionsList?.cod?.after;
    if (typeof v === "number" && v > 0) codLog = v;
  }
  return { cod: typeof d?.cod === "number" ? d.cod : null, cod_log: codLog, shipment_fees: typeof d?.shipmentFees === "number" ? d.shipmentFees : null };
}

async function bosta(path: string) {
  const key = Deno.env.get("BOSTA_API_KEY");
  if (!key) throw new Error("BOSTA_API_KEY is not set");
  const res = await fetch("https://app.bosta.co/api/v2" + path, { headers: { "content-type": "application/json", authorization: key } });
  return { status: res.status, body: await res.json().catch(() => null) };
}

Deno.serve(async (req) => {
  if (!CRON_SECRET || (req.headers.get("x-cron-secret") ?? "") !== CRON_SECRET) return json({ error: "not allowed" }, 401);
  try {
    const body = await req.json().catch(() => ({}));
    if (body?.mode === "health") return json(await health());
    // read-only look at Bosta wallet endpoints (GET only), for setting up the wallet mirror
    if (body?.mode === "probe" && Array.isArray(body.paths)) {
      const out: Record<string, unknown> = {};
      for (const p of body.paths.slice(0, 30)) {
        if (typeof p !== "string" || !/^\/[a-z0-9\-\/?=&_.]+$/i.test(p)) continue;
        const r = await bosta(p);
        out[p] = { status: r.status, sample: JSON.stringify(r.body).slice(0, Number(body.len) || 700) };
      }
      return json(out);
    }
    const { data: rows, error } = await admin.from("shipments")
      .select("id, order_id, order_name, tracking, recipient, cod_amount, nok_status, nok_location, nok_steps, exceptions, bosta_wallet, attempts, status, bosta_state, awb_path")
      .ilike("courier", "bosta%").neq("status", "cancelled").gte("created_at", new Date(Date.now() - 60 * 864e5).toISOString());
    if (error) throw error;
    let set = 0, wallets = 0;
    const NUM = ["cod", "bosta_fees", "shipping_fees", "bundle_discount", "collection_fees", "insurance_fees", "opening_package_fees", "flex_ship_fees", "cod_fees", "expedite_fees", "rto_discount", "promotion_discount_amount", "vat", "deposited_amt", "total_amount"];
    let audited = 0, mismatches = 0;
    for (const r of rows ?? []) {
      // audit: open shipments, compare with Bosta itself
      if (!["ready", "picked_up"].includes(String(r.status))) continue;
      const g = await bosta(`/deliveries/business/${encodeURIComponent(r.tracking)}`);
      if (g.status !== 200 || !g.body?.data) continue;
      const d = g.body.data;
      const st = d.state ?? {};
      const tl: { value?: string; done?: boolean }[] = Array.isArray(d.timeline) ? d.timeline : [];
      const exs = Array.isArray(st.exception) ? st.exception : [];
      // Bosta's list is not in time order: take the newest
      const lastEx = exs.slice().sort((a: { time?: string }, b: { time?: string }) => String(a.time ?? "").localeCompare(String(b.time ?? ""))).at(-1) ?? null;
      const returning = !!st.canceled || tl.some((t) => /return/i.test(String(t.value ?? "")) && t.done) || /return/i.test(String(st.value ?? "")) || st.receivedAtWarehouse?.warehouse?.type === "REVERSE_HUB";
      const delivered = !!st.deliveryTime || /^delivered/i.test(String(st.value ?? ""));
      const bs = {
        value: st.value ?? null, masked: d.maskedState ?? null, returning: returning && !delivered, delivered,
        canceled_at: st.canceled?.time ?? null,
        // Bosta is waiting for the owner to choose: return it or try again
        waiting: !delivered && !returning && (tl.some((t) => t.value === "waiting_for_business_action" && t.done) || (/^exception$/i.test(String(st.value ?? "")) && /cancel|refus/i.test(String(lastEx?.reason ?? "")))), attempts: typeof d.attemptsCount === "number" ? d.attemptsCount : null,
        last_exception: lastEx?.reason ?? null, last_exception_at: lastEx?.time ?? null, checked_at: new Date().toISOString(),
        ...bostaMoney(d),
        // Bosta's own step-by-step timeline (the one in its app), kept as is
        timeline: tl.map((t: { value?: string; done?: boolean; date?: string; desc?: string }) => ({ value: t.value ?? null, done: !!t.done, date: t.date ?? null, desc: t.desc ?? null })),
      };
      const upd: Record<string, unknown> = { bosta_state: bs };
      if (bs.attempts != null && bs.attempts !== r.attempts) upd.attempts = bs.attempts;
      await admin.from("shipments").update(upd).eq("id", r.id);
      audited++;
      // label missing (Bosta sometimes is not ready right after the shipment is created): fetch it again
      if (!r.awb_path && d._id) {
        for (const t of [`/deliveries/mass-awb?ids=${d._id}&requestedAwbType=A6`, `/deliveries/mass-awb?trackingNumbers=${r.tracking}&requestedAwbType=A6`]) {
          const a = await bosta(t);
          const x = a.body?.data;
          const b64 = typeof x === "string" ? x : x?.data ?? x?.pdf ?? null;
          if (a.status !== 200 || typeof b64 !== "string" || b64.length < 500) continue;
          const bytes = Uint8Array.from(atob(b64.replace(/^data:application\/pdf;base64,/, "")), (c) => c.charCodeAt(0));
          const path = `${r.id}-${Date.now()}.pdf`;
          const { error: ue } = await admin.storage.from("awb").upload(path, bytes, { contentType: "application/pdf", upsert: true });
          if (!ue) await admin.from("shipments").update({ awb_path: path, updated_at: new Date().toISOString() }).eq("id", r.id);
          break;
        }
      }
      // waiting for the owner's decision: remind her once an hour until she answers in Bosta
      if (bs.waiting) {
        const { count } = await admin.from("wa_alerts").select("id", { count: "exact", head: true })
          .eq("order_name", r.order_name ?? r.tracking).eq("kind", "Bosta: waiting for your decision").gte("created_at", new Date(Date.now() - 3600_000).toISOString());
        if (!count) await admin.from("wa_alerts").insert({
          order_name: r.order_name ?? r.tracking, order_id: r.order_id, customer: r.recipient?.name ?? null, phone: r.recipient?.phone ?? null, total: r.cod_amount,
          kind: "Bosta: waiting for your decision",
          detail: ["Open Bosta and choose: return it to you or try again", bs.last_exception ? `reason: ${bs.last_exception}` : "", `Tracking ${r.tracking}`].filter(Boolean).join(" · "),
        });
      }
      // the app's own reading: refused + still open = coming back
      const appRefused = (Array.isArray(r.exceptions) ? r.exceptions : []).some((e: Ex) => e.kind === "refused");
      const prev = r.bosta_state?.returning;
      if (appRefused !== bs.returning && prev !== bs.returning) {
        mismatches++;
        await admin.from("wa_alerts").insert({
          order_name: r.order_name ?? r.tracking, order_id: r.order_id, customer: r.recipient?.name ?? null, phone: r.recipient?.phone ?? null, total: r.cod_amount,
          kind: "Bosta audit",
          detail: [bs.returning ? "Bosta is returning it to you" : "Bosta is still delivering it", `Bosta status: ${bs.value ?? "?"}`, bs.last_exception ? `last reason: ${bs.last_exception}` : "", `Tracking ${r.tracking}`].filter(Boolean).join(" · "),
        });
      }
    }
    for (const r of rows ?? []) {
      // money figures: once delivered / returned, until Bosta has deposited it
      if (!r.bosta_wallet?.deposited_at && /deliver|return|settl|rto|lost|damage|refus/i.test(String(r.nok_status ?? ""))) {
        const g = await bosta(`/deliveries/business/${encodeURIComponent(r.tracking)}`);
        const c = g.status === 200 ? g.body?.data?.wallet?.cashCycle : null;
        const n = g.body?.data?.attemptsCount;
        if (typeof n === "number" && n !== r.attempts) await admin.from("shipments").update({ attempts: n }).eq("id", r.id);
        if (c && typeof c === "object") {
          const w: Record<string, unknown> = { size: c.size ?? null, deposited_at: c.deposited_at ?? null };
          for (const k of NUM) if (c[k] != null) w[k] = Number(c[k]);
          await admin.from("shipments").update({ bosta_wallet: w, updated_at: new Date().toISOString() }).eq("id", r.id);
          wallets++;
        }
      }
    }
    for (const r of rows ?? []) {
      const isEx = /^exception$/i.test(String(r.nok_status ?? "").trim());
      const steps: { label?: string; time?: string | null }[] = Array.isArray(r.nok_steps) ? r.nok_steps : [];
      const exSteps = steps.filter((s) => /^exception$/i.test(String(s.label ?? "").trim()) && s.time);
      const have: Ex[] = Array.isArray(r.exceptions) ? r.exceptions : [];
      // skip unless Bosta is in exception now, or an exception step has no saved reason yet, or nok_location needs clearing
      if (!isEx && exSteps.length <= have.length && !r.nok_location) continue;
      let reason: string | null = null;
      let list: Ex[] = have;
      if (isEx || exSteps.length > have.length) {
        const g = await bosta(`/deliveries/business/${encodeURIComponent(r.tracking)}`);
        if (g.status !== 200) continue; // try again next hour
        const n = g.body?.data?.attemptsCount; // Bosta's own count (one per day)
        if (typeof n === "number" && n !== r.attempts) await admin.from("shipments").update({ attempts: n }).eq("id", r.id);
        const ex = g.body?.data?.state?.exception;
        const arr = (Array.isArray(ex) ? ex : []).filter((e: { reason?: string }) => e?.reason);
        arr.sort((a: { time?: string }, b: { time?: string }) => String(a.time ?? "").localeCompare(String(b.time ?? ""))); // oldest first
        if (isEx && arr.length) reason = String(arr[arr.length - 1].reason).trim().slice(0, 200);
        const fresh: Ex[] = arr.map((e: { reason: string; time?: string; createdAt?: string; date?: string }, i: number) => {
          const txt = String(e.reason).trim().slice(0, 200);
          return { at: e.time ?? e.createdAt ?? e.date ?? exSteps[i]?.time ?? new Date().toISOString(), reason: txt, kind: kindOf(txt) };
        });
        if (fresh.length > have.length) list = fresh;
        else if (reason && !have.some((h) => h.reason === reason)) list = [...have, { at: exSteps.at(-1)?.time ?? new Date().toISOString(), reason, kind: kindOf(reason) }];
      }
      const changed = reason !== (r.nok_location ?? null) || list.length !== have.length;
      if (!changed) continue;
      await admin.from("shipments").update({ nok_location: reason, exceptions: list, updated_at: new Date().toISOString() }).eq("id", r.id);
      if (reason === (r.nok_location ?? null)) { set++; continue; }
      set++;
      if (reason) {
        const refused = kindOf(reason) === "refused";
        await admin.from("wa_alerts").insert({
          order_name: r.order_name ?? r.tracking, order_id: r.order_id, customer: r.recipient?.name ?? null, phone: r.recipient?.phone ?? null, total: r.cod_amount,
          kind: refused ? "Bosta: Refused by customer" : "Bosta: Not delivered",
          detail: [`Bosta reason: ${reason}`, `Tracking ${r.tracking}`].join(" · "),
        });
      }
    }
    return json({ checked: rows?.length ?? 0, set, wallets, audited, mismatches });
  } catch (e) {
    return json({ error: String((e as Error).message) }, 500);
  }
});
