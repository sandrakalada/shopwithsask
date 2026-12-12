// Bosta shows "Exception" when a delivery run fails; this reads Bosta's reason (e.g. "Cancellation - product issue" = refused)
// into shipments.nok_location so the app can say what happened, and alerts once per new reason. Cron hourly.
// Also saves Bosta's real money figures (wallet.cashCycle) into shipments.bosta_wallet once the cash is deposited.
// Audit (hourly): for every open shipment, Bosta's own state is saved in shipments.bosta_state
// {value, masked, returning, canceled_at, attempts, last_exception, checked_at}; the app uses it for "Refused · coming back"
// and attempts, and a "Bosta audit" alert pops when the app's reading disagrees with Bosta.
// A missing shipping label is downloaded again here.
// While Bosta waits for the owner to choose (return or try again), a "Bosta: waiting for your decision" alert pops once an hour.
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

async function bosta(path: string) {
  const key = Deno.env.get("BOSTA_API_KEY");
  if (!key) throw new Error("BOSTA_API_KEY is not set");
  const res = await fetch("https://app.bosta.co/api/v2" + path, { headers: { "content-type": "application/json", authorization: key } });
  return { status: res.status, body: await res.json().catch(() => null) };
}

Deno.serve(async (req) => {
  if (!CRON_SECRET || (req.headers.get("x-cron-secret") ?? "") !== CRON_SECRET) return json({ error: "not allowed" }, 401);
  try {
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
