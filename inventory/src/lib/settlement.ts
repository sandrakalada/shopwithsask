import type { Shipment } from "./db";
import { isDelivered } from "./courierStatus";

export const VAT = 0.14;

const has = (t: string, words: string[]) => words.some((w) => t.includes(w));

/** Bosta price list (EGP before 14% VAT, Small & Medium parcel, Dec 2026). fee = deliver, ret = return to origin (refused / not delivered), cret = customer return pickup. */
export const BOSTA_ZONES = {
  cairo: { label: "Cairo & Giza", fee: 97, ret: 87, cret: 107 },
  alex: { label: "Alexandria & Behira", fee: 102, ret: 92, cret: 112 },
  delta: { label: "Delta & Canal", fee: 110, ret: 100, cret: 120 },
  near: { label: "Near Upper", fee: 124, ret: 114, cret: 134 },
  far: { label: "Far Upper, Red Sea & Matrouh", fee: 140, ret: 130, cret: 150 },
  north: { label: "North Coast", fee: 144, ret: 134, cret: 154 },
  sinai: { label: "Sinai & New Valley", fee: 160, ret: 150, cret: 170 },
} as const;
/** Every order allows opening the parcel: + 7 EGP on the delivery fee. */
export const BOSTA_OPEN_PACKAGE = 7;
/** 1% of the cash collected above 2,000 EGP. */
export const BOSTA_COD_FREE = 2000;
export const BOSTA_COD_PCT = 0.01;
/** FlexShip: customer opens and refuses, pays this fee; Bosta keeps 20 of it. */
export const BOSTA_FLEX_FEE = 85;
export const BOSTA_FLEX_CUT = 20;
/** Paid to Bosta every month; fees are taken from this balance. */
export const BOSTA_MONTHLY = 2000;
/** Money already paid to Bosta (prepaid balance). Fees come out of it first, so cash is transferred in full until it runs out. Add a line for each new payment. */
export const BOSTA_BUNDLE_FEE = 0; // no fee on bundles (owner: paid exactly 2,000 each)
export const BOSTA_PAYMENTS: { date: string; amount: number; orders: number }[] = [{ date: "2026-12-01", amount: 2000, orders: 20 }, { date: "2026-12-13", amount: 2000, orders: 20 }];
/** Each 2,000 bundle covers 20 orders (Bosta counts orders, not money). */
export const bostaBundleOrders = () => BOSTA_PAYMENTS.reduce((t, p) => t + p.orders, 0);
export const bostaBundleFees = () => BOSTA_PAYMENTS.length * BOSTA_BUNDLE_FEE;
export const bostaPaidTotal = () => BOSTA_PAYMENTS.reduce((t, p) => t + p.amount, 0);
/** Old flat per-shipment cost; null = use the real fees above. */
export const BOSTA_BUNDLE: number | null = null;
/** Safe plan insurance: Bosta charged 5 EGP on every order so far (0.5% of value, min 5, max 20). */
export const BOSTA_INSURANCE = 5;
/** Bigger parcels cost more shipping than Normal (Small & Medium): Large + 5, X-Large + 10 (Bosta wallet, Dec 2026). */
export const BOSTA_L_EXTRA = 5;
export const BOSTA_XL_EXTRA = 10;
/**
 * What Bosta takes from the cash of one delivered order, VAT included (checked against the Bosta wallet, Dec 2026):
 * (insurance 5 + open package 7 + 1% of the cash above 2,000) x 1.14. Shipping itself is paid by the prepaid bundle.
 */
export function bostaCashFees(cod: number) {
  return (BOSTA_INSURANCE + BOSTA_OPEN_PACKAGE + Math.max(0, cod - BOSTA_COD_FREE) * BOSTA_COD_PCT) * (1 + VAT);
}
/** Old name kept for other screens: full delivered cost if nothing were prepaid (shipping + cash fees, VAT included). */
export function bostaDeliverFee(z: BostaZone, cod: number) {
  return BOSTA_ZONES[z].fee * (1 + VAT) + bostaCashFees(cod);
}
export type BostaZone = keyof typeof BOSTA_ZONES;
export const isBosta = (s: Pick<Shipment, "courier">) => /bosta/i.test(s.courier ?? "");

export function bostaZone(s: Pick<Shipment, "recipient">): BostaZone {
  const prov = (s.recipient.province ?? "").toLowerCase();
  const all = [s.recipient.province, s.recipient.city, s.recipient.address2, s.recipient.address1].filter(Boolean).join(" ").toLowerCase();
  const pick = (t: string): BostaZone | null => {
    if (has(t, ["north coast", "sahel", "الساحل", "alamein", "العلمين", "marina", "مارينا"])) return "north";
    if (has(t, ["sinai", "سيناء", "sharm", "شرم", "dahab", "دهب", "arish", "العريش", "new valley", "الوادي الجديد"])) return "sinai";
    if (has(t, ["qena", "قنا", "luxor", "الأقصر", "الاقصر", "aswan", "أسوان", "اسوان", "red sea", "البحر الأحمر", "البحر الاحمر", "hurghada", "الغردقة", "matrouh", "matruh", "مطروح"])) return "far";
    if (has(t, ["fayoum", "faiyum", "الفيوم", "beni suef", "bani suif", "بني سويف", "minya", "menya", "المنيا", "asyut", "assiut", "assuit", "أسيوط", "اسيوط", "sohag", "سوهاج"])) return "near";
    if (has(t, ["alex", "اسكندري", "إسكندري", "الاسكندرية", "behira", "beheira", "البحيرة", "damanhour"])) return "alex";
    if (has(t, ["sharq", "الشرقية", "zagazig", "الزقازيق", "dakahl", "الدقهلية", "mansoura", "المنصورة", "gharb", "الغربية", "tanta", "طنطا", "monuf", "menouf", "المنوفية", "kafr", "كفر", "damietta", "دمياط", "port said", "بورسعيد", "بور سعيد", "ismail", "isamilia", "الإسماعيلية", "الاسماعيلية", "suez", "السويس", "qalyub", "kalioubia", "القليوبية", "banha", "بنها", "10th of ramadan", "العاشر"])) return "delta";
    if (has(t, ["cairo", "القاهرة", "giza", "الجيزة", "october", "اكتوبر"])) return "cairo";
    return null;
  };
  return pick(prov) ?? pick(all) ?? "cairo";
}

export type Stage = "transfer" | "returned" | "settled" | "on_way" | "lost";

/** Bosta's own figures, saved from its wallet once the cash is deposited. */
export type BostaWallet = {
  size?: string | null; deposited_at?: string | null; cod?: number; bosta_fees?: number; shipping_fees?: number; bundle_discount?: number;
  collection_fees?: number; insurance_fees?: number; opening_package_fees?: number; flex_ship_fees?: number; vat?: number; deposited_amt?: number; total_amount?: number;
};
export const walletOf = (s: Shipment) => (s as Shipment & { bosta_wallet?: BostaWallet | null }).bosta_wallet ?? null;

/**
 * Bosta's weekly plan: each Wednesday it pays the cash deposited (Egypt time) in the Saturday-to-Friday week before.
 * Checked against Bosta, 16 Dec 2026: transfer of 15,207.23 = every deposit from 5 to 11 Dec.
 */
export function payDateFor(depositedAt: string) {
  const d = new Date(depositedAt);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + ((5 - d.getDay() + 7) % 7) + 5); // the Friday that ends its week, then the Wednesday after
  return d < FIRST_PAYDAY ? new Date(FIRST_PAYDAY) : d;
}

/**
 * Bosta's numbers only (no price list, no app math). What Bosta adds to the wallet for one order = cash collected - Bosta fees,
 * both from Bosta's own records. Collected = the wallet record's total_amount; when Bosta left it at 0 for a delivered order,
 * the last COD Bosta itself set on the delivery (bosta_state.cod_log): e.g. #1483, paid online through Bosta's own link (Flash),
 * counts in the Bosta Total Balance (checked 15 Dec 2026: 23,809.76). Not cashCycle.deposited_amt: it leaves out the 85 FlexShip fee.
 */
const bostaCollected = (s: Shipment, w: BostaWallet) =>
  Number(w.total_amount ?? 0) > 0 ? Number(w.total_amount) : /delivered/i.test(s.nok_status ?? "") ? Number(s.bosta_state?.cod_log ?? 0) : 0;
export function walletNet(s: Shipment, w: BostaWallet) {
  return Math.round((bostaCollected(s, w) - Number(w.bosta_fees ?? 0)) * 100) / 100;
}

export function stage(s: Shipment): Stage {
  const n = (s.nok_status ?? "").toLowerCase();
  const w = walletOf(s);
  if (/settled/.test(n) || (w?.deposited_at && (payDateFor(w.deposited_at).getTime() + 864e5 <= Date.now() || !!receivedOn(payDateFor(w.deposited_at)))) /* in the Bosta balance until it reaches the bank */) return "settled";
  if (/lost|damage/.test(n)) return "lost";
  if (/undeliver|return|cancel|rto|refus/.test(n) || (!n && (s.status === "returned" || s.status === "cancelled"))) return "returned";
  if (isDelivered(n) || (!n && s.status === "delivered")) return "transfer";
  return "on_way";
}

/**
 * fee = taken from the cash by Bosta (VAT incl.), shipping = Bosta shipping price (paid by the bundle while it lasts),
 * net = what reaches you. Uses Bosta's real numbers when it has deposited the cash (exact), otherwise the price list.
 */
export function settle(s: Shipment) {
  const st = stage(s);
  const z = bostaZone(s);
  const zone: string = z, zoneLabel = BOSTA_ZONES[z].label;
  const w = walletOf(s);
  if (w?.deposited_at && w.deposited_amt != null) {
    const shipping = w.shipping_fees ?? 0, bundle = w.bundle_discount ?? 0, fee = w.bosta_fees ?? 0;
    return { zone, zoneLabel, stage: st, cod: bostaCollected(s, w), fee, shipping, bundle, net: walletNet(s, w), exact: true, size: w.size ?? null, depositedAt: w.deposited_at, payDate: payDateFor(w.deposited_at).toISOString() };
  }
  // not deposited yet: Bosta's own COD on the delivery and Bosta's own fees (shipmentFees, shown with Bosta's 14% VAT as in its wallet)
  const bs = s.bosta_state;
  // refused / cancelled and coming back (Bosta says returning): no cash will come from it
  const returned = st === "returned" || st === "lost" || !!bs?.returning || !!bs?.canceled_at;
  const cod = returned ? 0 : Number(bs?.cod ?? bs?.cod_log ?? s.cod_amount ?? 0);
  const fee = bs?.shipment_fees != null ? Math.round(bs.shipment_fees * (1 + VAT) * 100) / 100 : 0;
  return { zone, zoneLabel, stage: st, cod, fee, shipping: 0, bundle: 0, net: Math.round((cod - fee) * 100) / 100, exact: false, size: w?.size ?? null, depositedAt: null as string | null, payDate: null as string | null };
}

/** Bosta transfers that reached the bank (owner's bank statement). Add a line for each new one. */
export const BOSTA_TRANSFERS_RECEIVED: { date: string; amount: number; ref: string }[] = [
  { date: "2026-12-16", amount: 15182.23, ref: "599ITEC263500FVM" }, // Bosta 15,207.23 minus 25 transfer fee
  { date: "2026-12-23", amount: 13790.55, ref: "599ITEC263570IF6" }, // Bosta 13,815.55 minus 25 transfer fee
];
export const receivedOn = (d: Date) => BOSTA_TRANSFERS_RECEIVED.find((t) => t.date === d.toLocaleDateString("en-CA")) ?? null;
/** Bosta pays out weekly on Wednesday (3), 25 EGP per transfer. */
export const PAYDAY = 3;
export const BOSTA_TRANSFER_FEE = 25;
/** Bosta's first transfer to the owner: Wednesday 16 Dec 2026 (nothing was paid out before it). */
export const FIRST_PAYDAY = new Date(2026, 11, 16);
export function nextPayday(from = new Date()) {
  const d = new Date(from);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + ((PAYDAY - d.getDay() + 7) % 7));
  return d;
}
export function lastPayday(from = new Date()) {
  const d = new Date(from);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() - PAYDAY + 7) % 7));
  // no transfer before the first one: nothing counts as already paid out
  return d < FIRST_PAYDAY ? new Date(0) : d;
}
