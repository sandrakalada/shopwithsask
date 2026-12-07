// Copies the owner's comments from each Shopify order timeline into orders.comments (they count in the customer score).
// Cron every 30 minutes: newest orders. {"all": true}: every order.
import { createClient } from "jsr:@supabase/supabase-js@2";

const SHOP = (Deno.env.get("SHOPIFY_SHOP") ?? "").replace(/\.myshopify\.com$/, "").replace(/^https?:\/\//, "");
const API = "2026-10";
const CRON_SECRET = Deno.env.get("CRON_SECRET") ?? "";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

let token: { value: string; exp: number } | null = null;
async function accessToken() {
  if (token && token.exp > Date.now() + 60_000) return token.value;
  const res = await fetch(`https://${SHOP}.myshopify.com/admin/oauth/access_token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: Deno.env.get("SHOPIFY_CLIENT_ID") ?? "", client_secret: Deno.env.get("SHOPIFY_CLIENT_SECRET") ?? "" }),
  });
  if (!res.ok) throw new Error(`Shopify login failed (${res.status})`);
  const d = await res.json();
  token = { value: d.access_token, exp: Date.now() + (d.expires_in ?? 86399) * 1000 };
  return token.value;
}
async function gql(query: string, variables: Record<string, unknown>) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://${SHOP}.myshopify.com/admin/api/${API}/graphql.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Shopify-Access-Token": await accessToken() },
      body: JSON.stringify({ query, variables }),
    });
    const body = await res.json().catch(() => ({}));
    const throttled = res.status === 429 || body.errors?.some?.((e: any) => e.extensions?.code === "THROTTLED");
    if (throttled && attempt < 5) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue; }
    if (!res.ok || body.errors) throw new Error(`Shopify: ${JSON.stringify(body.errors ?? body).slice(0, 300)}`);
    return body.data;
  }
}

const Q = `query($after: String) { orders(first: 25, after: $after, reverse: true) { pageInfo { hasNextPage endCursor }
  nodes { id events(first: 40, reverse: true) { nodes { __typename ... on CommentEvent { message createdAt } } } } } }`;

Deno.serve(async (req) => {
  const s = req.headers.get("x-cron-secret") ?? "";
  if (!CRON_SECRET || s !== CRON_SECRET) return json({ error: "not allowed" }, 401);
  try {
    const b = await req.json().catch(() => ({}));
    const pages = b.all ? 100 : 3; // newest 75 orders each run
    let after: string | null = null, seen = 0, changed = 0;
    for (let p = 0; p < pages; p++) {
      const d: any = await gql(Q, { after });
      const nodes = d.orders.nodes as any[];
      const ids = nodes.map((n) => String(n.id).split("/").pop());
      const { data: rows } = await admin.from("orders").select("id, comments").in("id", ids);
      const have = new Map((rows ?? []).map((r: any) => [String(r.id), JSON.stringify(r.comments ?? [])]));
      for (const n of nodes) {
        const id = String(n.id).split("/").pop()!;
        if (!have.has(id)) continue;
        const comments = (n.events.nodes as any[]).filter((e) => e.__typename === "CommentEvent" && e.message?.trim())
          .map((e) => ({ message: String(e.message).trim().slice(0, 500), at: e.createdAt }))
          .sort((a, z) => a.at.localeCompare(z.at));
        seen++;
        if (JSON.stringify(comments) !== have.get(id)) {
          await admin.from("orders").update({ comments }).eq("id", id);
          changed++;
        }
      }
      if (!d.orders.pageInfo.hasNextPage) break;
      after = d.orders.pageInfo.endCursor;
    }
    return json({ seen, changed });
  } catch (e) {
    return json({ error: String((e as Error).message) }, 500);
  }
});
