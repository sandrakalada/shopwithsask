import type { Shipment } from "./db";
import { isDelivered } from "./nokStatus";

/** Nok Courier price list (EGP, first kg). VAT 14% on top. Returns/cancellations: 70% of the delivery fee + VAT. */
export const NOK_ZONES = {
  cairo: { label: "Cairo", fee: 80 },
  giza: { label: "Giza", fee: 82 },
  alex: { label: "Alexandria", fee: 85 },
  delta: { label: "Delta & Canal", fee: 88 },
  north: { label: "North Coast", fee: 150 },
  upper: { label: "Upper Egypt & Red Sea", fee: 180 },
} as const;
export type NokZone = keyof typeof NOK_ZONES;
export const VAT = 0.14;
export const RETURN_SHARE = 0.7;
export const EXTRA_KG = 8;

const has = (t: string, words: string[]) => words.some((w) => t.includes(w));

export function nokZone(s: Pick<Shipment, "recipient">): NokZone {
  const prov = (s.recipient.province ?? "").toLowerCase();
  const all = [s.recipient.province, s.recipient.city, s.recipient.address2, s.recipient.address1].filter(Boolean).join(" ").toLowerCase();
  const pick = (t: string): NokZone | null => {
    if (has(t, ["north coast", "sahel", "الساحل", "matrouh", "matruh", "مطروح", "alamein", "العلمين", "marina", "مارينا"])) return "north";
    if (has(t, ["alex", "اسكندري", "إسكندري", "الاسكندرية"])) return "alex";
    if (has(t, ["asyut", "assiut", "أسيوط", "اسيوط", "sohag", "سوهاج", "qena", "قنا", "luxor", "الأقصر", "الاقصر", "aswan", "أسوان", "اسوان", "minya", "المنيا", "beni suef", "بني سويف", "fayoum", "faiyum", "الفيوم", "red sea", "البحر الأحمر", "البحر الاحمر", "hurghada", "الغردقة", "new valley", "الوادي الجديد", "sinai", "سيناء", "sharm", "شرم"])) return "upper";
    if (has(t, ["sharq", "الشرقية", "zagazig", "الزقازيق", "dakahl", "الدقهلية", "mansoura", "المنصورة", "gharb", "الغربية", "tanta", "طنطا", "monuf", "menouf", "المنوفية", "behe", "البحيرة", "damanhour", "kafr", "كفر", "damietta", "دمياط", "port said", "بورسعيد", "بور سعيد", "ismail", "الإسماعيلية", "الاسماعيلية", "suez", "السويس", "qalyub", "القليوبية", "banha", "بنها", "10th of ramadan", "العاشر"])) return "delta";
    if (has(t, ["giza", "الجيزة", "جيزة", "october", "اكتوبر", "أكتوبر", "zayed", "زايد", "haram", "الهرم", "dokki", "الدقي", "mohandes", "المهندسين", "faisal", "فيصل", "agouza", "العجوزة", "hadayek al ahram"])) return "giza";
    if (has(t, ["cairo", "القاهرة", "قاهرة"])) return "cairo";
    return null;
  };
  return pick(prov) ?? pick(all) ?? "cairo";
}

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
export const BOSTA_FLEX_FEE = 75;
export const BOSTA_FLEX_CUT = 20;
/** Paid to Bosta every month; fees are taken from this balance. */
export const BOSTA_MONTHLY = 2000;
/** Old flat per-shipment cost; null = use the real fees above. */
export const BOSTA_BUNDLE: number | null = null;
/** Bosta fee for one delivered order, VAT included. */
export function bostaDeliverFee(z: BostaZone, cod: number) {
  return (BOSTA_ZONES[z].fee + BOSTA_OPEN_PACKAGE + Math.max(0, cod - BOSTA_COD_FREE) * BOSTA_COD_PCT) * (1 + VAT);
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

export function stage(s: Shipment): Stage {
  const n = (s.nok_status ?? "").toLowerCase();
  if (/settled/.test(n)) return "settled";
  if (/lost|damage/.test(n)) return "lost";
  if (/undeliver|return|cancel|rto|refus/.test(n) || (!n && (s.status === "returned" || s.status === "cancelled"))) return "returned";
  if (isDelivered(n) || (!n && s.status === "delivered")) return "transfer";
  return "on_way";
}

export function settle(s: Shipment, kg = 1) {
  const st = stage(s);
  const cod = Number(s.cod_amount ?? 0);
  let zone: string, zoneLabel: string, deliveryFee: number, returnFee: number;
  if (isBosta(s)) {
    const z = bostaZone(s);
    zone = z; zoneLabel = BOSTA_ZONES[z].label;
    deliveryFee = BOSTA_BUNDLE ?? bostaDeliverFee(z, cod);
    returnFee = BOSTA_BUNDLE ?? BOSTA_ZONES[z].ret * (1 + VAT);
  } else {
    const z = nokZone(s);
    const base = NOK_ZONES[z].fee + Math.max(0, Math.ceil(kg) - 1) * EXTRA_KG;
    zone = z; zoneLabel = NOK_ZONES[z].label; deliveryFee = base * (1 + VAT); returnFee = base * RETURN_SHARE * (1 + VAT);
  }
  const fee = st === "returned" ? returnFee : st === "lost" ? 0 : deliveryFee;
  const net = st === "returned" ? -returnFee : st === "lost" ? 0 : cod - deliveryFee;
  return { zone, zoneLabel, stage: st, cod: st === "returned" || st === "lost" ? 0 : cod, fee, net, deliveryFee, returnFee };
}

/** Nok transfers every Monday. */
export function nextMonday(from = new Date()) {
  const d = new Date(from);
  d.setHours(0, 0, 0, 0);
  const add = (8 - d.getDay()) % 7;
  d.setDate(d.getDate() + add);
  return d;
}
export function lastMonday(from = new Date()) {
  const d = new Date(from);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return d;
}
