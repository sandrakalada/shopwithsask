"use client";

import { useLiveQuery } from "dexie-react-hooks";
import { useSyncExternalStore } from "react";
import { db, type Shipment } from "./db";
import { alertStore } from "./alerts";
import { stage, walletOf } from "./settlement";
import { isFailedAttempt, isRefused } from "./courierStatus";

const isCourier = (s: Shipment) => /bosta/i.test(s.courier) && !!s.tracking;

/** What is wrong with a shipment, in a few words (null = fine). */
export function shipmentProblem(s: Shipment): string | null {
  const p = rawProblem(s);
  // seen by the owner (alert read or closed): no red flag until something new happens
  return p && s.problem_ack === p ? null : p;
}

/** Marks a shipment's current problem as seen. */
export async function ackShipmentProblems(orderIds: (string | null | undefined)[]) {
  const { saveShipment } = await import("./shipments");
  for (const id of orderIds) {
    if (!id) continue;
    for (const s of await db.shipments.where("order_id").equals(String(id)).toArray()) {
      const p = rawProblem(s);
      if (p && s.problem_ack !== p) await saveShipment({ ...s, problem_ack: p });
    }
  }
}

function rawProblem(s: Shipment): string | null {
  if (s.status === "cancelled") return null;
  const n = (s.nok_status ?? "").toLowerCase();
  if (/lost|damage/.test(n)) return s.nok_status!;
  // owner already answered Bosta (return requested / cancelled): it is coming back, nothing to do
  if (s.bosta_state?.canceled_at || s.bosta_state?.returning) return null;
  if (/undeliver|pending|refus/.test(n)) return `${s.nok_status}: needs your answer to Bosta`;
  // owner already answered Bosta (return requested): nothing to do, it is coming back
  if (isRefused(s) && !s.bosta_state?.canceled_at && !s.bosta_state?.returning) return "Refused by customer: tell Bosta to return it or try again";
  if (s.bosta_state?.waiting) return "Bosta is waiting for your decision";
  if (isFailedAttempt(n)) return `${s.nok_status}: contact the customer`;
  if (isCourier(s) && !s.awb_path) return "No shipping label yet";
  if (isCourier(s) && !s.nok_status && Date.now() - new Date(s.created_at).getTime() > 3 * 3600_000) return "Bosta status not read yet";
  if (s.order_id && !s.shopify_fulfilled) return "Not marked shipped in Shopify";
  return null;
}

/** What is wrong for the money (Settlement), or null. */
export function settlementProblem(s: Shipment): string | null {
  if (!isCourier(s) || s.status === "cancelled") return null;
  const st = stage(s);
  if (st === "lost") return "Lost or damaged: follow up with Bosta";
  // delivered and Bosta has not deposited the cash 3 days later (deposited orders wait for their Wednesday, no alarm)
  if (st === "transfer" && !walletOf(s)?.deposited_at && Date.now() - new Date(s.updated_at).getTime() > 3 * 864e5) return "Delivered 3+ days ago, Bosta has not deposited the cash yet";
  return null;
}

export function useProblems() {
  const { shipProblems } = useSyncExternalStore(alertStore.subscribe, alertStore.get, alertStore.server);
  const counts = useLiveQuery(async () => {
    const ships = await db.shipments.toArray();
    return {
      tracking: ships.filter((s) => shipmentProblem(s)).length,
      settlement: ships.filter((s) => settlementProblem(s)).length,
    };
  }, []);
  const tracking = (counts?.tracking ?? 0) + shipProblems;
  const settlement = counts?.settlement ?? 0;
  return { tracking, settlement, any: tracking + settlement };
}

/** Red "!" flag. */
export const FLAG = "flex h-5 min-w-5 items-center justify-center rounded-full bg-danger px-1 text-[12px] leading-none font-bold text-white";
