"use client";

import { db, getMeta, setMeta, type OutboxItem, type Product, type Variant } from "./db";
import { supabase } from "./supabase";

export type SyncState = {
  running: boolean;
  online: boolean;
  lastSync: string | null;
  error: string | null;
};

let state: SyncState = { running: false, online: true, lastSync: null, error: null };
const listeners = new Set<() => void>();
const emit = (patch: Partial<SyncState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
export const syncStore = {
  get: () => state,
  subscribe: (l: () => void) => {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

const PAGE = 1000;
const EPOCH = "1970-01-01T00:00:00Z";

function isNetworkError(e: unknown) {
  const msg = String((e as { message?: string })?.message ?? e);
  return /fetch|network|Load failed|timeout|offline/i.test(msg);
}

async function pushGroup(table: OutboxItem["table"], rows: Record<string, unknown>[]) {
  const q =
    table === "stock_movements"
      ? supabase!.from(table).upsert(rows, { onConflict: "id", ignoreDuplicates: true })
      : supabase!.from(table).upsert(rows, { onConflict: table === "app_settings" ? "key" : "id" });
  const { error } = await q;
  if (error) throw error;
}

/** Calls the "shopify" Edge Function (stock sync with the Shopify store). */
export async function shopify(action: string, extra: Record<string, unknown> = {}) {
  const { data, error } = await supabase!.functions.invoke("shopify", { body: { action, ...extra } });
  if (error) {
    let msg = error.message;
    try {
      msg = (await (error as { context?: Response }).context?.json())?.error ?? msg;
    } catch {}
    throw new Error(msg);
  }
  return data as Record<string, unknown>;
}

let pushedMovements = false;
let reconciledThisSession = false;

async function push() {
  const items = await db.outbox.orderBy("seq").toArray();
  pushedMovements = items.some((i) => i.table === "stock_movements");
  let i = 0;
  while (i < items.length) {
    // send consecutive writes to the same table together, keeping the order
    const table = items[i].table;
    const group: OutboxItem[] = [];
    while (i < items.length && items[i].table === table && group.length < 200) group.push(items[i++]);
    // collapse repeated edits of the same product/variant to the latest one
    const rows =
      table === "stock_movements"
        ? group.map((g) => g.row)
        : [...new Map(group.map((g) => [(g.row.id ?? g.row.key) as string, g.row])).values()];
    try {
      await pushGroup(table, rows);
    } catch (e) {
      if (isNetworkError(e)) throw e;
      // a bad row should not block the queue: retry one by one and park failures
      for (const g of group) {
        try {
          await pushGroup(table, [g.row]);
        } catch (err) {
          if (isNetworkError(err)) throw err;
          const failed = JSON.parse((await getMeta("failed")) ?? "[]");
          failed.push({ ...g, error: (err as { message?: string }).message });
          await setMeta("failed", JSON.stringify(failed.slice(-50)));
        }
      }
    }
    await db.transaction("rw", db.outbox, db.movements, async () => {
      await db.outbox.bulkDelete(group.map((g) => g.seq!));
      if (table === "stock_movements")
        await db.movements.bulkUpdate(group.map((g) => ({ key: g.row.id as string, changes: { pending: 0 } })));
    });
  }
}

async function pullTable<T extends { updated_at: string }>(table: "products" | "variants") {
  const key = `cursor:${table}`;
  const saved = (await getMeta(key)) ?? EPOCH;
  // re-read the last minute too, in case a slower write landed with an earlier timestamp
  let cursor = new Date(Math.max(0, new Date(saved).getTime() - 60_000)).toISOString();
  const out: T[] = [];
  for (;;) {
    const { data, error } = await supabase!
      .from(table)
      .select("*")
      .gt("updated_at", cursor)
      .order("updated_at", { ascending: true })
      .limit(PAGE);
    if (error) throw error;
    out.push(...(data as T[]));
    if (data.length) cursor = (data[data.length - 1] as T).updated_at;
    if (data.length < PAGE) break;
  }
  return { rows: out, cursor: cursor > saved ? cursor : saved, key };
}

async function pull() {
  // all downloads at once (one round trip of waiting instead of ten)
  const movesCursor = (await getMeta("cursor:movements")) ?? EPOCH;
  const syncedTables = Promise.all([
    pullSynced("orders", db.orders).then(dropDeletedOrders),
    pullSynced("customers", db.customers),
    pullSynced("invoices", db.invoices),
    pullSynced("shipments", db.shipments).then(dropDeletedShipments),
    pullSynced("app_settings", db.settings),
  ]);
  syncedTables.catch(() => {}); // awaited below; avoids an unhandled warning if products fail first
  const [p, v, mv] = await Promise.all([
    pullTable<Product>("products"),
    pullTable<Variant>("variants"),
    supabase!
      .from("stock_movements")
      .select("id, variant_id, delta, reason, note, created_at, user_email, synced_at")
      .gt("synced_at", movesCursor)
      .order("synced_at", { ascending: true })
      .limit(PAGE),
  ]);
  const { data: moves, error } = mv;
  if (error) throw error;

  await db.transaction("rw", [db.products, db.variants, db.movements, db.outbox, db.meta], async () => {
    // movements written on this phone but not yet sent still count towards stock
    const pending = new Map<string, number>();
    for (const o of await db.outbox.where("table").equals("stock_movements").toArray()) {
      const id = o.row.variant_id as string;
      pending.set(id, (pending.get(id) ?? 0) + (o.row.delta as number));
    }
    if (p.rows.length) await db.products.bulkPut(p.rows);
    if (v.rows.length)
      await db.variants.bulkPut(
        v.rows.map((r) => ({
          ...r,
          price: r.price == null ? null : Number(r.price),
          cost: r.cost == null ? null : Number(r.cost),
          cost_sar: r.cost_sar == null ? null : Number(r.cost_sar),
          quantity: r.quantity + (pending.get(r.id) ?? 0),
        })),
      );
    if (moves?.length) {
      await db.movements.bulkPut(moves.map(({ synced_at: _s, ...m }) => (void _s, { ...m, pending: 0 })));
      await setMeta("cursor:movements", moves[moves.length - 1].synced_at);
    }
    await setMeta(p.key, p.cursor);
    await setMeta(v.key, v.cursor);
  });
  await syncedTables;
}


/** Self-check: compare every row id + change time on this phone with the server and fetch anything
 * missing or out of date. Catches rows the time-based download skipped (a write that committed late
 * with an older time stamp), so nothing can stay hidden. Runs at start and every 10 minutes. */
async function idsFrom(table: string, cols: string) {
  const out: Record<string, string>[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase!.from(table).select(cols).order(cols.split(",")[0]).range(from, from + PAGE - 1);
    if (error) throw error;
    out.push(...(data as unknown as Record<string, string>[]));
    if (data.length < PAGE) break;
  }
  return out;
}
async function fetchByIds(table: string, key: string, ids: string[], cols = "*") {
  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await supabase!.from(table).select(cols).in(key, ids.slice(i, i + 150));
    if (error) throw error;
    rows.push(...(data as unknown as Record<string, unknown>[]));
  }
  return rows;
}
const later = (a?: string | null, b?: string | null) => !!a && (!b || new Date(a).getTime() > new Date(b).getTime());
const NUMS = ["total", "subtotal", "shipping", "discounts", "discount", "amount_spent", "cod_amount"];

export async function reconcile() {
  const waitingIds = async (table: string) =>
    new Set((await db.outbox.where("table").equals(table).toArray()).map((o) => (o.row.id ?? o.row.key) as string));
  // products + variants (stamped with updated_at)
  for (const [table, store] of [["products", db.products], ["variants", db.variants]] as const) {
    const server = await idsFrom(table, "id,updated_at");
    const local = new Map(((await store.toArray()) as { id: string; updated_at: string }[]).map((r) => [r.id, r.updated_at]));
    const waiting = await waitingIds(table);
    const need = server.filter((r) => !waiting.has(r.id) && (!local.has(r.id) || later(r.updated_at, local.get(r.id)))).map((r) => r.id);
    const live = new Set(server.map((r) => r.id));
    const gone = [...local.keys()].filter((id) => !live.has(id) && !waiting.has(id));
    if (need.length) {
      const rows = await fetchByIds(table, "id", need);
      if (table === "variants") {
        const pending = new Map<string, number>();
        for (const o of await db.outbox.where("table").equals("stock_movements").toArray())
          pending.set(o.row.variant_id as string, (pending.get(o.row.variant_id as string) ?? 0) + (o.row.delta as number));
        await db.variants.bulkPut(
          (rows as unknown as Variant[]).map((r) => ({
            ...r,
            price: r.price == null ? null : Number(r.price),
            cost: r.cost == null ? null : Number(r.cost),
            cost_sar: r.cost_sar == null ? null : Number(r.cost_sar),
            quantity: r.quantity + (pending.get(r.id) ?? 0),
          })),
        );
      } else await db.products.bulkPut(rows as unknown as Product[]);
    }
    if (gone.length) await store.bulkDelete(gone);
  }
  // tables stamped with synced_at
  const synced: [string, string, typeof db.orders | typeof db.customers | typeof db.invoices | typeof db.shipments | typeof db.settings][] = [
    ["orders", "id", db.orders], ["customers", "id", db.customers], ["invoices", "id", db.invoices],
    ["shipments", "id", db.shipments], ["app_settings", "key", db.settings],
  ];
  for (const [table, key, store] of synced) {
    let server: Record<string, string>[];
    try { server = await idsFrom(table, `${key},synced_at`); } catch { continue; }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const local = new Map(((await (store as any).toArray()) as Record<string, string>[]).map((r) => [r[key], r.synced_at]));
    const waiting = await waitingIds(table);
    const need = server.filter((r) => !waiting.has(r[key]) && (!local.has(r[key]) || later(r.synced_at, local.get(r[key])))).map((r) => r[key]);
    if (!need.length) continue;
    const rows = (await fetchByIds(table, key, need)).map((r) => {
      const o = { ...r };
      for (const k of NUMS) if (o[k] != null) o[k] = Number(o[k]);
      return o;
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (store as any).bulkPut(rows);
  }
  // stock history
  const mvIds = await idsFrom("stock_movements", "id");
  const haveMv = new Set((await db.movements.toCollection().primaryKeys()) as string[]);
  const missMv = mvIds.map((r) => r.id).filter((id) => !haveMv.has(id));
  if (missMv.length) {
    const rows = await fetchByIds("stock_movements", "id", missMv, "id, variant_id, delta, reason, note, created_at, user_email");
    await db.movements.bulkPut(rows.map((m) => ({ ...(m as object), pending: 0 })) as never);
  }
  await setMeta("lastReconcile", new Date().toISOString());
}

/** Orders deleted in Shopify disappear here too. */
async function dropDeletedOrders() {
  const { data, error } = await supabase!.from("orders").select("id").limit(10000);
  if (error || !data || !data.length) return;
  const live = new Set(data.map((r) => r.id as string));
  const gone = (await db.orders.toCollection().primaryKeys()).filter((id) => !live.has(id as string));
  if (gone.length) await db.orders.bulkDelete(gone);
}

/** Shipments deleted on another device disappear here too. */
async function dropDeletedShipments() {
  const { data, error } = await supabase!.from("shipments").select("id").limit(5000);
  if (error || !data) return;
  const live = new Set(data.map((r) => r.id as string));
  const waiting = new Set((await db.outbox.where("table").equals("shipments").toArray()).map((o) => o.row.id as string));
  const gone = (await db.shipments.toCollection().primaryKeys()).filter((id) => !live.has(id as string) && !waiting.has(id as string));
  if (gone.length) await db.shipments.bulkDelete(gone);
}

/** Download rows changed since the last sync for tables stamped with synced_at. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function pullSynced(table: string, store: any) {
  const key = `cursor:${table}`;
  let cursor = (await getMeta(key)) ?? EPOCH;
  for (;;) {
    const { data, error } = await supabase!.from(table).select("*").gt("synced_at", cursor).order("synced_at", { ascending: true }).limit(PAGE);
    if (error) {
      if (/does not exist|schema cache/i.test(error.message)) return; // table not created yet
      throw error;
    }
    if (!data.length) break;
    // never overwrite an invoice/setting that is still waiting to upload from this phone
    const waiting = new Set(
      (await db.outbox.where("table").equals(table).toArray()).map((o) => (o.row.id ?? o.row.key) as string),
    );
    const rows = data
      .filter((r) => !waiting.has((r.id ?? r.key) as string))
      .map((r) => {
        const out = { ...r };
        for (const k of ["total", "subtotal", "shipping", "discounts", "discount", "amount_spent", "cod_amount"]) if (out[k] != null) out[k] = Number(out[k]);
        return out;
      });
    await store.bulkPut(rows);
    cursor = data[data.length - 1].synced_at;
    await setMeta(key, cursor);
    if (data.length < PAGE) break;
  }
}

export async function syncNow() {
  if (!supabase || state.running) return;
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    emit({ online: false });
    return;
  }
  const { data } = await supabase.auth.getSession();
  if (!data.session) return;
  emit({ running: true, error: null, online: true });
  try {
    await push();
    await pull(); // download first so the phone shows stock straight away
    const lastRec = await getMeta("lastReconcile");
    if (!reconciledThisSession || !lastRec || Date.now() - new Date(lastRec).getTime() > 10 * 60_000) {
      reconciledThisSession = true;
      await reconcile().catch((e) => setMeta("reconcileError", String(e?.message ?? e)));
    }
    const shippingOnly = data.session.user.app_metadata?.role === "shipping";
    // hand new stock changes to Shopify, and fully re-match with Shopify twice a day
    const lastPull = await getMeta("shopifyPull");
    const due = !lastPull || Date.now() - new Date(lastPull).getTime() > 12 * 3600_000;
    if (shippingOnly) {
      // labels-only accounts never run Shopify syncs
    } else if (due) {
      // the twice-a-day full check with Shopify takes a while: run it in the background, the app is ready already
      await setMeta("shopifyPull", new Date().toISOString());
      void shopify("pull")
        .then(() => pull())
        .catch((e) => setMeta("shopifyError", String(e.message)));
    } else if (pushedMovements) {
      await shopify("push").catch((e) => setMeta("shopifyError", String(e.message)));
    }
    const t = new Date().toISOString();
    await setMeta("lastSync", t);
    emit({ running: false, lastSync: t });
  } catch (e) {
    emit({
      running: false,
      online: isNetworkError(e) ? false : state.online,
      error: isNetworkError(e) ? null : ((e as { message?: string }).message ?? "Sync failed"),
    });
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
/** Ask for a sync soon (debounced) – called after every local write. */
export function requestSync(delay = 1200) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => void syncNow(), delay);
}

let started = false;
export function startSync() {
  if (started || typeof window === "undefined") return;
  started = true;
  void getMeta("lastSync").then((t) => emit({ lastSync: t, online: navigator.onLine }));
  window.addEventListener("online", () => {
    emit({ online: true });
    requestSync(300);
  });
  window.addEventListener("offline", () => emit({ online: false }));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") requestSync(300);
  });
  setInterval(() => {
    if (document.visibilityState === "visible") void syncNow();
  }, 60_000);
  requestSync(100);
  listenLive();
}

/** Instant updates: any change in the database (new order, stock moved on another phone,
 * a Shopify webhook) triggers a sync within a second instead of waiting for the next minute. */
function listenLive() {
  if (!supabase) return;
  const ch = supabase.channel("live-changes");
  for (const table of ["orders", "variants", "stock_movements", "products", "customers", "invoices", "shipments"])
    ch.on("postgres_changes", { event: "*", schema: "public", table }, () => requestSync(800));
  ch.subscribe();
}

/** Wipe local data (used on sign-out). Pending changes are lost, so callers confirm first. */
export async function resetLocal() {
  await Promise.all([
    db.products.clear(), db.variants.clear(), db.movements.clear(), db.outbox.clear(), db.meta.clear(),
    db.orders.clear(), db.customers.clear(), db.invoices.clear(), db.settings.clear(), db.shipments.clear(),
  ]);
}
