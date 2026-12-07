// Bosta helper: change a delivery before pickup (COD, items, area, refusal fee), cancel it, refresh its label,
// and read the delivery address to pick the right Bosta city + area. Cron secret, or a signed-in app user for area lookups.
import { createClient } from "jsr:@supabase/supabase-js@2";

const BOSTA = "https://app.bosta.co/api/v2";
const CRON_SECRET = Deno.env.get("CRON_SECRET") ?? "";
const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "authorization, x-client-info, apikey, content-type", "access-control-allow-methods": "POST, OPTIONS" };
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json", ...CORS } });

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
async function bosta(path: string, init: RequestInit = {}) {
  const key = Deno.env.get("BOSTA_API_KEY");
  if (!key) throw new Error("BOSTA_API_KEY is not set");
  const res = await fetch(BOSTA + path, { ...init, headers: { "content-type": "application/json", authorization: key, ...(init.headers ?? {}) } });
  const text = await res.text();
  let body: any = text;
  try { body = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, body };
}
const msg = (r: { status: number; body: any }) => (typeof r.body === "object" ? r.body?.message || JSON.stringify(r.body).slice(0, 300) : String(r.body).slice(0, 300)) || `Bosta answered ${r.status}`;
const summary = (d: any) => ({ state: d?.state?.value ?? null, city: d?.dropOffAddress?.city?.name ?? null, area: d?.dropOffAddress?.district?.name ?? d?.dropOffAddress?.zone?.name ?? null, firstLine: d?.dropOffAddress?.firstLine ?? null, cod: d?.cod ?? null, itemsCount: d?.specs?.packageDetails?.itemsCount ?? null, description: d?.specs?.packageDetails?.description ?? null, flexFee: d?.flexShippingInfo?.amountToBeCollected ?? null });

/** Refusal fee (customer opens and refuses) = that region's delivery fee on the website. Unknown city: null (left as Bosta set it). */
function regionFee(city: string | null | undefined): number | null {
  const c = String(city ?? "").toLowerCase();
  if (!c) return null;
  if (/cairo|giza|helwan|october/.test(c)) return 85;
  if (/alex/.test(c)) return 120;
  if (/matrouh|marsa|north coast|sahel|sinai|sharm|dahab|arish/.test(c)) return 165;
  if (/beheira|behira|dakahl|gharb|monuf|menof|qalyub|kalyub|kalioub|sharq|sharkia|kafr|damiet|port ?said|ismail|suez/.test(c)) return 100;
  if (/fayo|faiyum|beni|bani|minya|menia|menya|assiut|assuit|asyut|sohag|qena|luxor|aswan|red sea|hurghada|new valley|wadi/.test(c)) return 199;
  return null;
}
async function setRegionFee(d: any) {
  const fee = regionFee(d?.dropOffAddress?.city?.name);
  const now = d?.flexShippingInfo?.amountToBeCollected ?? null;
  if (fee == null || fee === now) return { changed: false, fee, now };
  const r = await bosta(`/deliveries/business/${d._id}`, { method: "PUT", body: JSON.stringify({ flexShippingInfo: { ...(d.flexShippingInfo ?? {}), amountToBeCollected: fee } }) });
  return { changed: r.status < 300, fee, now, error: r.status < 300 ? null : msg(r) };
}


/* ---------- Area matcher: reads the delivery address and picks the Bosta city + area (only areas Bosta delivers to) ---------- */
let cityCache: any[] | null = null;
const districtCache = new Map<string, any[]>();
async function cities() {
  if (cityCache) return cityCache;
  const r = await bosta(`/cities?countryId=60e4482c7cb7d4bc4849c4d5`);
  if (r.status !== 200) throw new Error(`Bosta cities: ${msg(r)}`);
  return (cityCache = r.body?.data?.list ?? []);
}
async function districts(cityId: string) {
  if (districtCache.has(cityId)) return districtCache.get(cityId)!;
  const r = await bosta(`/cities/${cityId}/districts`);
  if (r.status !== 200) throw new Error(`Bosta areas: ${msg(r)}`);
  const list = Array.isArray(r.body?.data) ? r.body.data : [];
  districtCache.set(cityId, list);
  return list;
}
/** lower case, Arabic letter variants unified, "el"/"al"/"ال" dropped */
const norm = (x: string) => ` ${String(x ?? "").toLowerCase()
  .replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي").replace(/[ئء]/g, "ي").replace(/ؤ/g, "و").replace(/[ً-ْ]/g, "")
  .replace(/[،؛؟ـ]/g, " ").replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 0x660))
  .replace(/[^a-z0-9؀-ۿ]+/g, " ")
  .replace(/(^|\s)(el|al)\s?(?=[a-z])/g, "$1").replace(/(^|\s)ال(?=\S)/g, "$1")
  .replace(/\s+/g, " ").trim()} `;
/** spelling-proof form: Mostafa = Mustafa = Moustafa, Kamel = Kamil, Gaber = Gabir */
const skel = (x: string) => norm(x).replace(/[a-z]+/g, (w) => (w[0] + w.slice(1).replace(/[aeiouy]/g, "")).replace(/(.)\1+/g, "$1")).replace(/\s+/g, " ");
function lev(a: string, b: string) {
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}
/** words that say nothing about the place on their own */
const GENERIC = new Set(["zone", "district", "area", "hay", "st", "street", "compound", "compund", "buildings", "building", "عمارات", "عماره", "residence", "city", "phase", "sector", "block", "meter", "منطقه", "حي", "شارع", "مجاوره", "كمبوند", "كومبوند", "مدينه", "اول", "اولي", "ثاني", "ثانيه", "تاني", "تانيه", "ثالث", "ثالثه", "رابع", "رابعه", "خامس", "خامسه", "سادس", "سادسه", "سابع", "سابعه", "تامن", "تاسع", "شرق", "غرب", "شمال", "جنوب"]);
const meaningful = (seg: string) => norm(seg).trim().split(" ").filter((w) => w && !GENERIC.has(w) && !/^\d+$/.test(w) && w.length >= 2).join(" ");
const CITY_WORDS: Record<string, string[]> = {
  Cairo: ["cairo", "القاهره", "helwan", "حلوان", "nasr city", "مدينه نصر", "heliopolis", "مصر الجديده", "new cairo", "تجمع", "maadi", "معادي", "rehab", "رحاب", "shorouk", "شروق", "obour", "عبور", "mokattam", "مقطم", "madinaty", "madinty", "مدينتي", "zamalek", "زمالك", "zeitoun", "زيتون"],
  Giza: ["giza", "جيزه", "october", "اكتوبر", "zayed", "زايد", "haram", "هرم", "dokki", "دقي", "mohandessin", "مهندسين", "faisal", "فيصل", "حدايق اهرام", "hadayek ahram", "agouza", "عجوزه"],
  Alexandria: ["alexandria", "اسكندريه", "alex"],
  Behira: ["beheira", "behira", "بحيره", "damanhour", "دمنهور"],
  "El Kalioubia": ["qalyubia", "kalyubia", "qaliubiya", "قليوبيه", "banha", "بنها", "shubra el kheima", "شبرا الخيمه"],
  Assuit: ["asyut", "assiut", "اسيوط"],
  "Bani Suif": ["beni suef", "bani sweif", "بني سويف"],
  Menya: ["minya", "minia", "المنيا", "منيا"],
  "Kafr Alsheikh": ["kafr el sheikh", "kafr elsheikh", "كفر الشيخ"],
  Sharqia: ["sharqia", "sharkia", "شرقيه", "zagazig", "زقازيق"],
  Dakahlia: ["dakahlia", "دقهليه", "mansoura", "منصوره"],
  Gharbia: ["gharbia", "غربيه", "tanta", "طنطا", "mahalla", "محله"],
  Monufia: ["monufia", "menoufia", "منوفيه", "shebin", "شبين"],
};
// spellings people use -> Bosta's names (specific ones first)
const SYN: [RegExp, string][] = [
  [/(tagamo?u?a?|tagammoa|tagmo3|التجمع)\s*(5|al\s*5ames|el\s*5ames|el\s*khames|al\s*khames|5ames|khames|الخامس)|fifth settlement|5th settlement/gi, "5th settlement fifth settlement"],
  [/(tagamo?u?a?|tagammoa|tagmo3|التجمع)\s*(1|el\s*awal|al\s*awal|الاول)|first settlement/gi, "1st settlement"],
  [/tagamo?u?a?|tagmo3|التجمع/gi, "new cairo"],
  [/gad[ie]da/gi, "gedida"], [/heliopolis/gi, "masr gedida"], [/nozaha/gi, "nozha"], [/manial/gi, "manyal"],
  [/champ?[oi]ll?[io]on|شامبليون/gi, "downtown cairo"], [/rab[a3]a|رابعه/gi, "nasr city"], [/sheikh?\s*zayed|el\s*sheikh\s*zayed/gi, "sheikh zayed"], [/sheich/gi, "sheikh"],
  [/almaza\b/gi, "almazah"], [/ard\s*(el|al)?\s*golf|ارض الجولف/gi, "masr gedida"], [/الهضي(?=\s)/g, "الهضبه"], [/madinty/gi, "madinaty"], [/\b(al|el)?\s*dyar\b/gi, "diyar"],
];

async function guessArea(text: string, province: string) {
  const all = await cities();
  const fix = (x: string) => { for (const [re, to] of SYN) x = x.replace(re, (m) => `${m} ${to}`); return x; };
  const body = fix(text);
  // "حدايق الاهرام220": digits stuck to Arabic words
  const sep = (x: string) => x.replace(/([؀-ۿ])(\d)/g, "$1 $2").replace(/(\d)([؀-ۿ])/g, "$1 $2");
  const t = norm(sep(`${body} ${province}`)), ts = skel(sep(`${body} ${province}`)), tb = norm(sep(body)), tbs = skel(sep(body)), p = norm(province);
  const tFlat = t.replace(/\s/g, "");
  const nums = new Set((tb.match(/\d+/g) ?? []).map(Number));
  if (/تسعين|tes3een|tesseen|90th/.test(tb)) nums.add(90);
  const words = t.trim().split(" ");
  const cityNames = (c: any) => [c.name, c.nameAr, c.alias, ...(CITY_WORDS[c.name] ?? [])].filter(Boolean) as string[];
  const inText = (w: string, where = t) => { const n = norm(w); return n.trim().length >= 3 && where.includes(n); };
  // typo in the city ("Alexadria"): one or two letters off a city name
  const near = (w: string) => { const n = norm(w).trim(); return n.length >= 5 && !n.includes(" ") && words.some((x) => x.length >= 5 && lev(x, n) <= (n.length >= 8 ? 2 : 1)); };
  const inProvince = (c: any) => !!p.trim() && cityNames(c).some((w) => { const n = norm(w); return n.trim().length >= 3 && p.includes(n); });
  const namedInText = (c: any) => cityNames(c).some((w) => inText(w, tb));
  let cands = all.filter((c: any) => inProvince(c) || namedInText(c));
  if (!cands.length) cands = all.filter((c: any) => cityNames(c).some(near));
  // Shopify addresses often say Cairo for Giza areas (and the other way round): look in both
  if (!cands.length || cands.some((c: any) => /^(cairo|giza)$/i.test(c.name))) for (const n of ["Cairo", "Giza"]) { const c = all.find((x: any) => x.name === n); if (c && !cands.includes(c)) cands.push(c); }

  /** how well one segment of an area name appears in the address: exact > spelling-proof > one letter off */
  const segScore = (seg: string, bodyOnly = false) => {
    const m = meaningful(seg);
    if (m.length < 3) return 0;
    const [tt, tk] = bodyOnly ? [tb, tbs] : [t, ts];
    if (tt.includes(` ${m} `)) return m.length + 2;
    const k = skel(m);
    if (/[a-z]/.test(k) && k.replace(/\s/g, "").length >= 5 && tk.includes(k)) return m.length;
    // "Lakeview" = "Lake View"
    if (m.includes(" ") && /^[a-z ]+$/.test(m) && m.replace(/\s/g, "").length >= 6 && tFlat.includes(m.replace(/\s/g, ""))) return m.length;
    if (!m.includes(" ") && m.length >= 5 && words.some((w) => w[0] === m[0] && Math.abs(w.length - m.length) <= 1 && lev(w, m) === 1)) return m.length - 1;
    return 0;
  };
  /** "5th Settlement - South 90 St." / "Mustafa Kamel (Sidi Gaber)": main parts must all match, the part in brackets adds to it */
  const nameScore = (name: string, bodyOnly = false) => {
    if (!name) return 0;
    const br = String(name).match(/^(.*?)\s*\((.*)\)\s*$/);
    const main = br ? br[1] : String(name);
    const extra = br ? br[2] : "";
    const segs = main.split(/\s+[-–]\s+/).filter((x) => meaningful(x).length >= 3);
    let score = 0;
    if (segs.length) {
      for (const sg of segs) { const v = segScore(sg, bodyOnly); if (!v) return 0; score += v; }
    }
    const ev = extra ? segScore(extra, bodyOnly) : 0;
    // "District 01", "Madinaty - B1", "Street 9": a number in the name that is not in the address loses to the plain area
    const miss = (main.match(/\d+/g) ?? []).some((n) => !nums.has(Number(n))) ? 6 : 0;
    // "Zone 5 (ElShorouk)", "District 04 (ElSheikh Zayed)": only the place in brackets says where; its number must follow zone / district / حي in the address
    if (!segs.length) {
      if (!ev) return 0;
      const n = (main.match(/\d+/g) ?? []).map(Number);
      return !n.length || n.every((x) => new RegExp(`(zone|district|hay|حي|منطقه|مجاوره|مرحله|phase)\\s+(\\S{1,2}\\s+)?0*${x}(?!\\d)`).test(tb)) ? ev + (n.length ? 6 : 0) : 0;
    }
    return Math.max(1, score + (ev ? ev + 1 : 0) - miss);
  };
  let best: any = null;
  for (const c of cands) {
    const cityBonus = (namedInText(c) ? 4 : 0) + (inProvince(c) ? 1 : 0);
    for (const d of await districts(c._id)) {
      if (d.dropOffAvailability === false) continue; // Bosta does not deliver there
      const own = Math.max(nameScore(d.districtName), nameScore(d.districtOtherName));
      const zone = Math.max(nameScore(d.zoneName, true), nameScore(d.zoneOtherName, true));
      const zoneMain = d.districtName === d.zoneName || norm(d.districtName).includes(norm(d.zoneName));
      // a zone-only match ("6 October" with no district) picks a district of that zone, the zone's own one first
      const score = own ? own + 2 + (zone && d.districtName !== d.zoneName ? 3 : 0) : zone ? zone + (zoneMain ? 1 : 0) : 0;
      if (!score) continue;
      const total = score + cityBonus;
      if (!best || total > best.score) best = { score: total, cityId: c._id, cityName: c.name, districtId: d.districtId, districtName: d.districtName, zoneName: d.zoneName };
    }
  }
  return best ?? { score: 0, cityId: cands[0]?._id ?? null, cityName: cands[0]?.name ?? null, districtId: null, districtName: null, zoneName: null };
}

async function label(shipmentId: string, deliveryId: string, tracking: string) {
  for (const t of [`/deliveries/mass-awb?ids=${deliveryId}&requestedAwbType=A6`, `/deliveries/mass-awb?trackingNumbers=${tracking}&requestedAwbType=A6`]) {
    const r = await bosta(t);
    const d = r.body?.data;
    const b64 = typeof d === "string" ? d : d?.data ?? d?.pdf ?? null;
    if (r.status === 200 && typeof b64 === "string" && b64.length > 500) {
      const bytes = Uint8Array.from(atob(b64.replace(/^data:application\/pdf;base64,/, "")), (c) => c.charCodeAt(0));
      // new file name, so phones that kept the old label fetch this one
      const path = `${shipmentId}-${Date.now()}.pdf`;
      const { error } = await admin.storage.from("awb").upload(path, bytes, { contentType: "application/pdf", upsert: true });
      if (error) return `label not saved: ${error.message}`;
      const { error: e2 } = await admin.from("shipments").update({ awb_path: path, updated_at: new Date().toISOString() }).eq("id", shipmentId);
      return e2 ? `label saved, shipment not updated: ${e2.message}` : `label refreshed (${path})`;
    }
  }
  return "label not downloaded";
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const cron = req.headers.get("x-cron-secret") ?? "";
  const isCron = !!CRON_SECRET && safeEqual(cron, CRON_SECRET);
  try {
    const b = await req.json();
    // area lookups: also for the signed-in app
    if (b.action === "area" || b.action === "districts") {
      if (!isCron) {
        const jwt = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
        const { data } = jwt ? await admin.auth.getUser(jwt) : { data: { user: null } };
        if (!data?.user) return json({ error: "not allowed" }, 401);
      }
      if (b.action === "districts") return json((await districts(String(b.cityId))).filter((d: any) => d.dropOffAvailability !== false).map((d: any) => ({ id: d.districtId, name: d.districtName === d.zoneName ? d.districtName : `${d.districtName} (${d.zoneName})` })).sort((a: any, z: any) => a.name.localeCompare(z.name)));
      return json(await guessArea(String(b.text ?? ""), String(b.province ?? "")));
    }
    if (!isCron) return json({ error: "not allowed" }, 401);
    const tracking = String(b.tracking ?? "");
    const g = await bosta(`/deliveries/business/${encodeURIComponent(tracking)}`);
    const d = g.body?.data;
    if (g.status !== 200 || !d?._id) return json({ error: `not found: ${msg(g)}` }, 404);
    if (b.action === "get") return json(summary(d));
    if (b.action === "label" && b.shipmentId) return json({ label: await label(String(b.shipmentId), d._id, tracking), now: summary(d) });
    if (b.action === "flex-auto") {
      // new shipment: wait for the app to finish saving its label, then set the region's refusal fee
      await new Promise((res) => setTimeout(res, 15000));
      const fresh = (await bosta(`/deliveries/business/${encodeURIComponent(tracking)}`)).body?.data ?? d;
      const f = await setRegionFee(fresh);
      const lbl = f.changed && b.shipmentId ? await label(String(b.shipmentId), d._id, tracking) : null;
      return json({ ...f, label: lbl });
    }
    if (b.action === "cancel") {
      // owner asked to cancel this delivery (only before pickup)
      const tries: string[] = [];
      let ok = false;
      for (const [m, p] of [["DELETE", `/deliveries/business/${d._id}/terminate`], ["DELETE", `/deliveries/business/${d._id}`], ["DELETE", `/deliveries/${d._id}`], ["PUT", `/deliveries/business/${d._id}/terminate`]] as const) {
        const r = await bosta(p, { method: m });
        tries.push(`${m} ${p}: ${r.status} ${r.status < 300 ? "" : msg(r)}`);
        if (r.status < 300) { ok = true; break; }
      }
      const after = (await bosta(`/deliveries/business/${encodeURIComponent(tracking)}`)).body?.data;
      if (ok && b.shipmentId) await admin.from("shipments").update({ status: "cancelled", nok_status: after?.state?.value ?? "Cancelled", updated_at: new Date().toISOString() }).eq("id", String(b.shipmentId));
      return json({ ok, tries, after: summary(after) });
    }
    if (b.action !== "update") return json({ error: "unknown action" }, 400);
    // only the fields sent are changed
    const patch: Record<string, unknown> = {};
    if (b.cod != null) patch.cod = Math.max(0, Math.round(Number(b.cod) || 0));
    if (b.itemsCount != null || b.description != null) patch.specs = { ...(d.specs ?? {}), packageDetails: { ...(d.specs?.packageDetails ?? {}), ...(b.itemsCount != null ? { itemsCount: Math.max(1, Number(b.itemsCount) || 1) } : {}), ...(b.description != null ? { description: String(b.description).slice(0, 200) } : {}) } };
    if (b.districtId) patch.dropOffAddress = { city: String(b.cityName ?? d.dropOffAddress?.city?.name ?? ""), districtId: String(b.districtId), firstLine: String(b.firstLine ?? d.dropOffAddress?.firstLine ?? "").slice(0, 250) };
    if (b.flexFee != null) patch.flexShippingInfo = { ...(d.flexShippingInfo ?? {}), amountToBeCollected: Math.max(0, Math.round(Number(b.flexFee) || 0)) };
    const body = JSON.stringify(patch);
    const tries: string[] = [];
    let ok = false;
    for (const p of [`/deliveries/business/${d._id}`]) {
      const r = await bosta(p, { method: "PUT", body });
      tries.push(`${p}: ${r.status} ${r.status < 300 ? "" : msg(r)}`);
      if (r.status < 300) { ok = true; break; }
    }
    let after = (await bosta(`/deliveries/business/${encodeURIComponent(tracking)}`)).body?.data;
    // area changed: the refusal fee follows the new region
    if (ok && b.districtId && b.flexFee == null && (await setRegionFee(after)).changed) after = (await bosta(`/deliveries/business/${encodeURIComponent(tracking)}`)).body?.data;
    const lbl = ok && b.shipmentId ? await label(String(b.shipmentId), d._id, tracking) : null;
    return json({ ok, tries, after: summary(after), label: lbl });
  } catch (e) {
    return json({ error: String((e as Error).message) }, 500);
  }
});
