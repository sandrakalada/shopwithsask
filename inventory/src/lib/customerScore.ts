import { useLiveQuery } from "dexie-react-hooks";
import { db, type Shipment } from "@/lib/db";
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

/** 100 to start, minus 20 for each failed delivery attempt and 40 for each parcel returned or refused. */
export function scoreShipments(list: Shipment[]): Score {
  const live = list.filter((s) => s.status !== "cancelled");
  const delivered = live.filter((s) => s.status === "delivered" || isDelivered(s.nok_status)).length;
  const returned = live.filter((s) => s.status === "returned" || (isReturned(s.nok_status) && !isDelivered(s.nok_status))).length;
  const failed = live.reduce((t, s) => t + failedAttempts(s), 0);
  const tried = delivered + returned + failed;
  if (!tried) return { score: null, label: "New", tone: "bg-sand text-taupe", delivered, failed, returned, shipments: live.length, advice: "No delivery history yet." };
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
    return scoreShipments(mine);
  }, [sig]);
}

/** Score for every phone at once (lists). */
export function useScoresByPhone() {
  return useLiveQuery(async () => {
    const by = new Map<string, Shipment[]>();
    for (const s of await db.shipments.toArray()) {
      const k = phoneKey(s.recipient?.phone);
      if (k.length >= 9) (by.get(k) ?? by.set(k, []).get(k)!).push(s);
    }
    return new Map([...by].map(([k, l]) => [k, scoreShipments(l)]));
  }, []);
}
