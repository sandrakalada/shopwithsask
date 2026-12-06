// Small helper: change a Bosta delivery before pickup (COD, item count, description) and refresh its label.
// Called only from the database with the shared cron secret.
import { createClient } from "jsr:@supabase/supabase-js@2";

const BOSTA = "https://app.bosta.co/api/v2";
const CRON_SECRET = Deno.env.get("CRON_SECRET") ?? "";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function bosta(path: string, init: RequestInit = {}) {
  const key = Deno.env.get("BOSTA_API_KEY");
  if (!key) throw new Error("BOSTA_API_KEY is not set");
  const res = await fetch(BOSTA + path, { ...init, headers: { "content-type": "application/json", authorization: key, ...(init.headers ?? {}) } });
  const text = await res.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body };
}
const msg = (r: { status: number; body: any }) => (typeof r.body === "object" ? r.body?.message || JSON.stringify(r.body).slice(0, 300) : String(r.body).slice(0, 300)) || `Bosta answered ${r.status}`;
const summary = (d: any) => ({ state: d?.state?.value ?? null, cod: d?.cod ?? null, itemsCount: d?.specs?.packageDetails?.itemsCount ?? null, description: d?.specs?.packageDetails?.description ?? null });

async function label(shipmentId: string, deliveryId: string, tracking: string) {
  for (const t of [`/deliveries/mass-awb?ids=${deliveryId}&requestedAwbType=A6`, `/deliveries/mass-awb?trackingNumbers=${tracking}&requestedAwbType=A6`]) {
    const r = await bosta(t);
    const d = r.body?.data;
    const b64 = typeof d === "string" ? d : d?.data ?? d?.pdf ?? null;
    if (r.status === 200 && typeof b64 === "string" && b64.length > 500) {
      const bytes = Uint8Array.from(atob(b64.replace(/^data:application\/pdf;base64,/, "")), (c) => c.charCodeAt(0));
      // new file name, so phones that kept the old label fetch this one
      const path = `${shipmentId}-${Date.now()}.pdf`;
      const { error } = await admin.storage.from("awb").upload(path, bytes, { contentType: "application/pdf", upsert: true });
      if (error) return `label not saved: ${error.message}`;
      const { error: e2 } = await admin.from("shipments").update({ awb_path: path, updated_at: new Date().toISOString() }).eq("id", shipmentId);
      return e2 ? `label saved, shipment not updated: ${e2.message}` : `label refreshed (${path})`;
    }
  }
  return "label not downloaded";
}

Deno.serve(async (req) => {
  const cron = req.headers.get("x-cron-secret") ?? "";
  if (!CRON_SECRET || !safeEqual(cron, CRON_SECRET)) return json({ error: "not allowed" }, 401);
  try {
    const b = await req.json();
    const tracking = String(b.tracking ?? "");
    const g = await bosta(`/deliveries/business/${encodeURIComponent(tracking)}`);
    const d = g.body?.data;
    if (g.status !== 200 || !d?._id) return json({ error: `not found: ${msg(g)}` }, 404);
    if (b.action === "get") return json(summary(d));
    if (b.action === "label" && b.shipmentId) return json({ label: await label(String(b.shipmentId), d._id, tracking), now: summary(d) });
    if (b.action !== "update") return json({ error: "unknown action" }, 400);
    const specs = { ...(d.specs ?? {}), packageDetails: { ...(d.specs?.packageDetails ?? {}), itemsCount: Math.max(1, Number(b.itemsCount) || 1), description: String(b.description ?? "").slice(0, 200) } };
    const body = JSON.stringify({ cod: Math.max(0, Math.round(Number(b.cod) || 0)), specs });
    const tries: string[] = [];
    let ok = false;
    for (const p of [`/deliveries/business/${d._id}`]) {
      const r = await bosta(p, { method: "PUT", body });
      tries.push(`${p}: ${r.status} ${r.status < 300 ? "" : msg(r)}`);
      if (r.status < 300) { ok = true; break; }
    }
    const after = (await bosta(`/deliveries/business/${encodeURIComponent(tracking)}`)).body?.data;
    const lbl = ok && b.shipmentId ? await label(String(b.shipmentId), d._id, tracking) : null;
    return json({ ok, tries, after: summary(after), label: lbl });
  } catch (e) {
    return json({ error: String((e as Error).message) }, 500);
  }
});
