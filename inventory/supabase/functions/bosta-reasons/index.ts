// Bosta shows "Exception" when a delivery run fails; this reads Bosta's reason (e.g. "Cancellation - product issue" = refused)
// into shipments.nok_location so the app can say what happened, and alerts once per new reason. Cron hourly.
import { createClient } from "jsr:@supabase/supabase-js@2";

const CRON_SECRET = Deno.env.get("CRON_SECRET") ?? "";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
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
      .select("id, order_id, order_name, tracking, recipient, cod_amount, nok_status, nok_location")
      .ilike("courier", "bosta%").neq("status", "cancelled").or("nok_status.ilike.exception,nok_location.not.is.null");
    if (error) throw error;
    let set = 0;
    for (const r of rows ?? []) {
      let reason: string | null = null;
      if (/^exception$/i.test(String(r.nok_status ?? "").trim())) {
        const g = await bosta(`/deliveries/business/${encodeURIComponent(r.tracking)}`);
        const ex = g.body?.data?.state?.exception;
        const last = Array.isArray(ex) && ex.length ? ex[ex.length - 1] : null;
        reason = last?.reason ? String(last.reason).trim().slice(0, 200) : null;
        if (g.status !== 200) continue; // try again next hour
      }
      if (reason === (r.nok_location ?? null)) continue;
      await admin.from("shipments").update({ nok_location: reason, updated_at: new Date().toISOString() }).eq("id", r.id);
      set++;
      if (reason) {
        const refused = /cancel|refus|reject|product issue|don.?t want|not interested/i.test(reason);
        await admin.from("wa_alerts").insert({
          order_name: r.order_name ?? r.tracking, order_id: r.order_id, customer: r.recipient?.name ?? null, phone: r.recipient?.phone ?? null, total: r.cod_amount,
          kind: refused ? "Bosta: Refused by customer" : "Bosta: Not delivered",
          detail: [`Bosta reason: ${reason}`, `Tracking ${r.tracking}`].join(" · "),
        });
      }
    }
    return json({ checked: rows?.length ?? 0, set });
  } catch (e) {
    return json({ error: String((e as Error).message) }, 500);
  }
});
