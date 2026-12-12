"use client";

import type { Order, Shipment } from "@/lib/db";

const FIN: Record<string, [string, string]> = {
  PAID: ["Paid", "bg-emerald-50 text-emerald-700"],
  PENDING: ["Unpaid", "bg-amber-50 text-amber-700"],
  PARTIALLY_PAID: ["Part paid", "bg-amber-50 text-amber-700"],
  REFUNDED: ["Refunded", "bg-sand text-taupe"],
  PARTIALLY_REFUNDED: ["Part refunded", "bg-sand text-taupe"],
  VOIDED: ["Voided", "bg-sand text-taupe"],
  AUTHORIZED: ["Authorized", "bg-sky-50 text-sky-700"],
};
const FUL: Record<string, [string, string]> = {
  FULFILLED: ["Fulfilled", "bg-emerald-50 text-emerald-700"],
  UNFULFILLED: ["Unfulfilled", "bg-amber-50 text-amber-700"],
  PARTIALLY_FULFILLED: ["Part fulfilled", "bg-amber-50 text-amber-700"],
  IN_PROGRESS: ["In progress", "bg-sky-50 text-sky-700"],
  ON_HOLD: ["On hold", "bg-sand text-taupe"],
  SCHEDULED: ["Scheduled", "bg-sand text-taupe"],
  RESTOCKED: ["Restocked", "bg-sand text-taupe"],
};

/** compact = Orders list preview: no Unpaid / Unfulfilled and no instapay-pending / cod-confirmed tags (the Confirmed Instapay / Confirmed COD badges show them). */
export function StatusPills({ o, compact = false }: { o: Order; compact?: boolean }) {
  if (o.cancelled_at) return <Pill cls="bg-red-50 text-red-700">Cancelled</Pill>;
  const f = compact && o.financial_status === "PENDING" ? ["", ""] : FIN[o.financial_status ?? ""] ?? [o.financial_status ?? "", "bg-sand text-taupe"];
  const u = compact && o.fulfillment_status === "UNFULFILLED" ? ["", ""] : FUL[o.fulfillment_status ?? ""] ?? [o.fulfillment_status ?? "", "bg-sand text-taupe"];
  const tags = showTags(o).filter((t) => !compact || !/^(instapay-pending|cod-confirmed|order-confirmed)$/i.test(t));
  return (
    <span className="flex flex-wrap gap-1">
      {f[0] && <Pill cls={f[1]}>{f[0]}</Pill>}
      {u[0] && <Pill cls={u[1]}>{u[0]}</Pill>}
      {tags.map((t) => <Pill key={t} cls={tagTone(t)}>{t}</Pill>)}
    </span>
  );
}

/** Shopify tags worth seeing (internal import tags hidden). */
export const showTags = (o: Order) => {
  const tags = o.tags ?? [];
  const wa = waStatus(o);
  const rest = tags.filter((t) => !/^(original-date-|status-|imported|wa-(sent|delivered|read|failed)$)/i.test(t));
  return wa ? [wa, ...rest] : rest;
};
/** WhatsApp confirmation message status from the wa-* tags (best one wins). */
export const waStatus = (o: Order) => {
  const has = (t: string) => (o.tags ?? []).some((x) => x.toLowerCase() === t);
  // a reply from the customer (button tap) means the message was read
  const replied = (o.tags ?? []).some((x) => /^(order-confirmed|cod-confirmed|instapay-pending|change-requested|cancel-requested)$/i.test(x));
  return has("wa-read") || replied ? "WhatsApp read" : has("wa-failed") ? "WhatsApp failed" : has("wa-delivered") ? "WhatsApp delivered" : has("wa-sent") ? "WhatsApp sent" : null;
};
const tagTone = (t: string) =>
  t === "WhatsApp read" || t === "WhatsApp delivered" ? "bg-sky-50 text-sky-700" : t === "WhatsApp failed" ? "bg-red-50 text-red-700" : /^WhatsApp/.test(t) ? "bg-sand text-taupe" : /confirm|verified/i.test(t) ? "bg-emerald-50 text-emerald-700" : /change|request/i.test(t) ? "bg-amber-50 text-amber-800" : /cancel|reject|fake/i.test(t) ? "bg-red-50 text-red-700" : "bg-sand text-taupe";

/** Express or Standard delivery from the checkout shipping line (nothing for old imported orders). */
export const deliverySpeed = (o: Order) => (!o.shipping_title ? null : /express/i.test(o.shipping_title) ? "Express" : "Standard");
export function DeliveryPill({ o }: { o: Order }) {
  const d = deliverySpeed(o);
  if (!d) return null;
  return <Pill cls={d === "Express" ? "bg-orange-500 text-white" : "bg-slate-100 text-slate-700"}>{d}</Pill>;
}

/** Same customer: Shopify customer id, else the phone number's last 10 digits. */
export const customerKey = (o: Order) => o.customer_id || (orderPhone(o) ?? "").replace(/\D/g, "").slice(-10) || null;
/** Order number for each customer (1st, 2nd, 3rd ...), by date. Cancelled orders do not count. */
export function orderRanks(orders: Order[]) {
  const by = new Map<string, Order[]>();
  for (const o of orders) { const k = customerKey(o); if (k && !o.cancelled_at) (by.get(k) ?? by.set(k, []).get(k)!).push(o); }
  const rank = new Map<string, number>();
  for (const list of by.values()) list.sort((a, b) => a.created_at.localeCompare(b.created_at)).forEach((o, i) => rank.set(o.id, i + 1));
  return rank;
}
/** "x2", "x3" next to the name from the customer's 2nd order on. */
export function RepeatPill({ n }: { n?: number }) {
  if (!n || n < 2) return null;
  return <span className="ml-1.5 inline-block rounded-full bg-violet-100 px-1.5 py-0.5 align-middle text-[11px] font-bold text-violet-800" title={`Order number ${n} from this customer`}>x{n}</span>;
}

/** Working day number of today, counting the order day as day 1 (Friday off; an order placed on a Friday starts on Saturday). */
function workingDayNumber(fromIso: string, to = new Date()) {
  const d = new Date(fromIso);
  d.setHours(0, 0, 0, 0);
  const end = new Date(to);
  end.setHours(0, 0, 0, 0);
  let n = 0;
  for (; d <= end; d.setDate(d.getDate() + 1)) if (d.getDay() !== 5) n++;
  return Math.max(1, n);
}
/** Promised delivery time, same as the WhatsApp confirmation: Express 2 working days; Standard by destination,
 * Cairo & Giza 5, Alexandria / Delta / Canal / North Coast 7, Upper Egypt / Red Sea / Sinai / New Valley 9. */
const FAR = /red sea|luxor|aswan|asyut|assiut|sohag|qena|minya|beni suef|faiyum|fayoum|new valley|sinai|البحر الأحمر|الأقصر|أسوان|اسوان|أسيوط|اسيوط|سوهاج|قنا|المنيا|بني سويف|الفيوم|الوادي الجديد|سيناء/i;
const MID = /alexandria|alex|north coast|matrouh|port said|ismailia|suez|damietta|dakahlia|sharq|sharkia|qalyubia|kafr|gharbia|monufia|menofia|beheira|behira|الإسكندرية|الاسكندرية|مطروح|الساحل|بورسعيد|الإسماعيلية|الاسماعيلية|السويس|دمياط|الدقهلية|الشرقية|القليوبية|كفر الشيخ|الغربية|المنوفية|البحيرة/i;
export const maxDeliveryDays = (o: Order) => {
  if (deliverySpeed(o) === "Express") return 2;
  const where = `${o.shipping_address?.province ?? ""} ${o.shipping_address?.city ?? ""}`;
  return FAR.test(where) ? 9 : MID.test(where) ? 7 : 5;
};
/** Bar that fills from the order date to the promised delivery time: green, then amber, red on the last day, dark red when late.
 * Hidden once delivered, returned, cancelled or delivered in person. */
export function DeliveryBar({ o, ship }: { o: Order; ship?: Shipment | null }) {
  if (o.cancelled_at || !o.shipping_title) return null;
  if (ship && ["delivered", "returned", "cancelled"].includes(ship.status)) return null;
  if (!ship && o.fulfillment_status === "FULFILLED") return null;
  const max = maxDeliveryDays(o);
  const days = workingDayNumber(o.created_at);
  const pct = Math.min(100, Math.max(4, (days / max) * 100));
  const late = days > max;
  const color = late ? "bg-red-800" : days >= max ? "bg-red-500" : days >= max - 1 ? "bg-orange-500" : days / max >= 0.5 ? "bg-amber-400" : "bg-emerald-500";
  const text = late ? `Late by ${days - max} day${days - max === 1 ? "" : "s"}` : `Day ${days} of ${max}`;
  return (
    <div className="flex items-center gap-2" title={`${deliverySpeed(o)}: up to ${max} working days`}>
      <div className="h-1.5 min-w-16 flex-1 overflow-hidden rounded-full bg-sand"><div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} /></div>
      <span className={`shrink-0 text-[11px] font-semibold ${late ? "text-red-800" : days >= max ? "text-red-600" : "text-taupe"}`}>{text}</span>
    </div>
  );
}

function Pill({ cls, children }: { cls: string; children: React.ReactNode }) {
  return <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${cls}`}>{children}</span>;
}

export const orderCustomerName = (o: Order) => o.shipping_address?.name ?? o.email ?? "Customer";
export const orderPhone = (o: Order) => o.shipping_address?.phone ?? o.phone ?? null;
export const fmtDate = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
export const paymentLabel = (o: Order) => {
  const g = (o.payment_gateways ?? []).join(" ").toLowerCase();
  if (g.includes("cash") || g.includes("cod")) return "Cash on delivery";
  if (g.includes("instapay")) return "Instapay";
  return o.payment_gateways?.[0] ?? "";
};
