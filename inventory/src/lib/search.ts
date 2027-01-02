/** Forgiving search: every word typed must appear somewhere (any order), ignoring case,
 * extra spaces, plurals ("olives" finds "Olive"), dashes and Arabic letter variants. */
const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0640]/g, "") // Arabic diacritics + tatweel
    .replace(/[أإآ]/g, "ا").replace(/ة/g, "ه").replace(/ى/g, "ي")
    .replace(/[-_/,.&()]+/g, " ");
const stem = (w: string) => (w.length > 4 && w.endsWith("es") ? w.slice(0, -2) : w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);

export function matchesSearch(term: string, fields: (string | null | undefined)[]) {
  const hay = norm(fields.filter(Boolean).join(" "));
  const compact = hay.replace(/\s+/g, "");
  const words = norm(term).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  return words.every((w) => hay.includes(w) || hay.includes(stem(w)) || compact.includes(w));
}
