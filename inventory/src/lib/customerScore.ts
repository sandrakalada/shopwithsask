import { useLiveQuery } from "dexie-react-hooks";
import { db, type Order, type Shipment } from "@/lib/db";
import { isDelivered, isFailedAttempt, isReturned } from "@/lib/courierStatus";

/** Bosta allows 3 delivery attempts per shipment. */
export const MAX_ATTEMPTS = 3;

export const phoneKey = (p?: string | null) => (p ?? "").replace(/\D/g, "").slice(-10);

/** Failed delivery attempts on one shipment (a delivered parcel's last attempt was the good one). */
export function failedAttempts(s: Shipment) {
  const n = s.attempts ?? 0;
  if (!n) return 0;
  if (s.status === "delivered" || isDelivered(s.nok_status)) return n - 1;
  if (s.status === "returned" || isReturned(s.nok_status) || isFailedAttempt(s.nok_status)) return n;
  return Math.max(n - 1, 0); // out with the courier right now
}

export type Score = {
  score: number | null; // null = no shipments yet
  label: "New" | "Reliable" | "Okay" | "Risky";
  tone: string;
  delivered: number;
  failed: number;
  returned: number;
  shipments: number;
  advice: string;
};

/** Orders she received before Bosta (or without a Bosta shipment): paid and fulfilled, not cancelled. */
export const receivedOrder = (o: Order) => !o.cancelled_at && /^paid$/i.test(o.financial_status ?? "") && /^fulfilled$/i.test(o.fulfillment_status ?? "");

/** 100 to start, minus 20 for each failed delivery attempt and 40 for each parcel returned or refused.
 * Paid and fulfilled orders without a Bosta shipment count as delivered. */
export function scoreShipments(list: Shipment[], orders: Order[] = []): Score {
  const live = list.filter((s) => s.status !== "cancelled");
  const shipped = new Set(live.map((s) => s.order_id).filter(Boolean));
  const extra = orders.filter((o) => receivedOrder(o) && !shipped.has(o.id)).length;
  const delivered = live.filter((s) => s.status === "delivered" || isDelivered(s.nok_status)).length + extra;
  const returned = live.filter((s) => s.status === "returned" || (isReturned(s.nok_status) && !isDelivered(s.nok_status))).length;
  const failed = live.reduce((t, s) => t + failedAttempts(s), 0);
  const tried = delivered + returned + failed;
  if (!tried) return { score: null, label: "New", tone: "bg-sand text-taupe", delivered, failed, returned, shipments: live.length, advice: "No delivery history yet." };
  if (!failed && !returned) return { score: 100, label: "Reliable", tone: "bg-emerald-100 text-emerald-800", delivered, failed, returned, shipments: live.length, advice: `Received ${delivered} order${delivered === 1 ? "" : "s"}. Ship as usual.` };
  const score = Math.max(0, Math.min(100, 100 - 20 * failed - 40 * returned));
  if (score >= 90) return { score, label: "Reliable", tone: "bg-emerald-100 text-emerald-800", delivered, failed, returned, shipments: live.length, advice: "Receives orders. Ship as usual." };
  if (score >= 60) return { score, label: "Okay", tone: "bg-amber-50 text-amber-800", delivered, failed, returned, shipments: live.length, advice: "Missed a delivery before. Confirm on WhatsApp before shipping." };
  return { score, label: "Risky", tone: "bg-red-50 text-red-700", delivered, failed, returned, shipments: live.length, advice: "Refused or missed deliveries. Ask for Instapay before shipping." };
}

/** Score for everyone with one of these phone numbers (all their shipments). */
export function useCustomerScore(phones: (string | null | undefined)[]) {
  const keys = [...new Set(phones.map(phoneKey).filter((k) => k.length >= 9))];
  const sig = keys.sort().join(",");
  return useLiveQuery(async () => {
    if (!keys.length) return undefined;
    const all = await db.shipments.toArray();
    const mine = all.filter((s) => keys.includes(phoneKey(s.recipient?.phone)));
    const orders = (await db.orders.toArray()).filter((o) => keys.includes(phoneKey(orderPhone(o))));
    return scoreShipments(mine, orders);
  }, [sig]);
}

/** Score for every phone at once (lists). */
export const orderPhone = (o: Order) => o.shipping_address?.phone || o.phone || null;

export function useScoresByPhone() {
  return useLiveQuery(async () => {
    const by = new Map<string, { s: Shipment[]; o: Order[] }>();
    const slot = (k: string) => by.get(k) ?? by.set(k, { s: [], o: [] }).get(k)!;
    for (const s of await db.shipments.toArray()) {
      const k = phoneKey(s.recipient?.phone);
      if (k.length >= 9) slot(k).s.push(s);
    }
    for (const o of await db.orders.toArray()) {
      const k = phoneKey(orderPhone(o));
      if (k.length >= 9) slot(k).o.push(o);
    }
    return new Map([...by].map(([k, v]) => [k, scoreShipments(v.s, v.o)]));
  }, []);
}
