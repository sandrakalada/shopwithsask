import { useLiveQuery } from "dexie-react-hooks";
import { db, type Order, type Shipment } from "@/lib/db";
import { isDelivered, isFailedAttempt, isRefused, isReturned } from "@/lib/courierStatus";

/** Bosta allows 3 delivery attempts per shipment. */
export const MAX_ATTEMPTS = 3;

export const phoneKey = (p?: string | null) => (p ?? "").replace(/\D/g, "").slice(-10);

/** Failed delivery attempts on one shipment (a delivered parcel's last attempt was the good one). */
export function failedAttempts(s: Shipment) {
  const n = s.attempts ?? 0;
  if (!n) return 0;
  if (s.status === "delivered" || isDelivered(s.nok_status)) return n - 1;
  if (isRefused(s)) return Math.max(n - 1, 0); // the refusal counts as a return, not a missed attempt
  if (s.status === "returned" || isReturned(s.nok_status) || isFailedAttempt(s.nok_status)) return n;
  return Math.max(n - 1, 0); // out with the courier right now
}

export type Score = {
  score: number | null; // null = no shipments yet
  label: "New" | "High" | "Mid" | "Low";
  tone: string;
  delivered: number;
  failed: number;
  returned: number;
  ignored: number; // read the WhatsApp confirmation but never answered
  good: number; // her good comments on their orders
  bad: number; // her bad comments on their orders
  comments: { message: string; at: string; order: string; tone: "good" | "bad" | null }[];
  shipments: number;
  advice: string;
};

/** Orders she received before Bosta (or without a Bosta shipment): paid and fulfilled, not cancelled. */
export const receivedOrder = (o: Order) => !o.cancelled_at && /^paid$/i.test(o.financial_status ?? "") && /^fulfilled$/i.test(o.fulfillment_status ?? "");

/** Read the WhatsApp confirmation (blue ticks) but never tapped a reply, 24 hours or more after the order.
 * Not counted when the order went ahead anyway (shipped, fulfilled or paid). */
const REPLY = /^(order-confirmed|cod-confirmed|instapay-pending|change-requested|cancel-requested)$/i;
export const ignoredWhatsApp = (o: Order, shipped: Set<string>) => {
  const tags = o.tags ?? [];
  if (!tags.some((t) => /^wa-read$/i.test(t)) || tags.some((t) => REPLY.test(t))) return false;
  if (shipped.has(o.id) || /^fulfilled$/i.test(o.fulfillment_status ?? "") || /^paid$/i.test(o.financial_status ?? "")) return false;
  return Date.now() - new Date(o.created_at).getTime() > 86400_000;
};

/** Her comments on the order timeline in Shopify: good, bad or neither (English and Egyptian Arabic). */
const arn = (x: string) => ` ${x.toLowerCase().replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/ذ/g, "ز").replace(/[ً-ْ]/g, "").replace(/[^a-z0-9\u0600-\u06ff']+/g, " ").replace(/\s+/g, " ").trim()} `;
const BAD = /( مرهق| رخم| وحش| سيي| زفت| قليل(ه)? (ال)?زوق| قليل(ه)? (ال)?ادب| مش محترم| غير محترم| زنان| زن | نصاب| كداب| مزعج| صعب(ه)? | لييم| بتتخانق| خناقه| مش (هتعامل|هبيع|نبيع|تتعامل)| بلوك| حظر| بلاك| مشكله| مشاكل| رفض| رفضت| بتهزر| hard| attitude| rude| annoying| difficult| bad | worst| terrible| fake| liar| scam| refused| block| ban | blacklist| problem| rude| don'?t sell| never again| not serious| prank| troll| impolite| disrespect)/;
const NOT_GOOD = /( مش| مو| not| isn'?t| wasn'?t| غير) (كويس|لزيز|لطيف|محترم|حلو|good|nice|polite|kind|easy)/;
const GOOD = /( كويس| لزيز| لطيف| محترم| زوق| ممتاز| جميل| سكر| عسل| حلو| شاطر| رايق| زبون دايم| بنتعامل| good| nice| lovely| sweet| great| polite| excellent| kind| easy| amazing| loyal| perfect)/;
export const commentTone = (m: string): "good" | "bad" | null => { const t = arn(m); return BAD.test(t) || NOT_GOOD.test(t) ? "bad" : GOOD.test(t) ? "good" : null; };

/** 100 to start, minus 20 for each failed delivery attempt, 40 for each parcel returned or refused,
 * 10 for each WhatsApp confirmation read without an answer and 20 for each bad comment she wrote on their orders; +5 for each good comment. Paid and fulfilled orders without a Bosta shipment count as delivered. */
export function scoreShipments(list: Shipment[], orders: Order[] = []): Score {
  const live = list.filter((s) => s.status !== "cancelled");
  const shipped = new Set(live.map((s) => s.order_id).filter(Boolean) as string[]);
  const extra = orders.filter((o) => receivedOrder(o) && !shipped.has(o.id)).length;
  const delivered = live.filter((s) => s.status === "delivered" || isDelivered(s.nok_status)).length + extra;
  const returned = live.filter((s) => s.status === "returned" || isRefused(s) || (isReturned(s.nok_status) && !isDelivered(s.nok_status))).length;
  const failed = live.reduce((t, s) => t + failedAttempts(s), 0);
  const ignored = orders.filter((o) => ignoredWhatsApp(o, shipped)).length;
  const comments = orders.flatMap((o) => (o.comments ?? []).map((c) => ({ ...c, order: o.name, tone: commentTone(c.message) })))
    .sort((a, z) => z.at.localeCompare(a.at));
  const good = comments.filter((c) => c.tone === "good").length;
  const bad = comments.filter((c) => c.tone === "bad").length;
  const base = { delivered, failed, returned, ignored, good, bad, comments, shipments: live.length };
  const tried = delivered + returned + failed + ignored + good + bad;
  if (!tried) return { score: null, label: "New", tone: "bg-gray-200 text-gray-700", ...base, advice: "No delivery history yet." };
  if (!failed && !returned && !ignored && !bad) return { score: 100, label: "High", tone: "bg-green-600 text-white", ...base, advice: `Received ${delivered} order${delivered === 1 ? "" : "s"}. Ship as usual.` };
  const score = Math.max(0, Math.min(100, 100 - 20 * failed - 40 * returned - 10 * ignored - 20 * bad + 5 * good));
  const why = !failed && !returned
    ? [bad ? `Your note: "${comments.find((c) => c.tone === "bad")!.message}".` : "", ignored ? `Read the WhatsApp confirmation without answering${ignored > 1 ? ` (${ignored} times)` : ""}.` : ""].filter(Boolean).join(" ")
    : "";
  if (score >= 90) return { score, label: "High", tone: "bg-green-600 text-white", ...base, advice: why ? `${why} Call or message before shipping.` : "Receives orders. Ship as usual." };
  if (score >= 60) return { score, label: "Mid", tone: "bg-orange-500 text-white", ...base, advice: why ? `${why} Call or message before shipping.` : "Missed a delivery before. Confirm on WhatsApp before shipping." };
  return { score, label: "Low", tone: "bg-red-600 text-white", ...base, advice: why ? `${why} Ask for Instapay before shipping.` : "Refused or missed deliveries. Ask for Instapay before shipping." };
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
