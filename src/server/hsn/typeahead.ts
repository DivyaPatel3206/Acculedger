/**
 * HSN/SAC type-ahead (Day 9). Pure, in memory, built once per master version.
 *
 * Two sorted arrays, both searched with binary search (O(log n) per lookup):
 *  • `codes`: every code sorted as text. Typing digits ("5402") finds the block of codes starting with them:
 *    lo = lowerBound("5402"), hi = lowerBound("5402￿"). Because the HSN tree is encoded in the digits
 *    (2 = chapter, 4 = heading, 6 = sub-heading, 8 = tariff item), that block is exactly the sub-tree.
 *  • `words`: every (word, entry) pair from the descriptions, sorted by word. Typing "cott yar" looks up each
 *    word prefix the same way and intersects the matching entries.
 * Each result carries its chapter/heading/sub-heading descriptions (exact binary search on `codes`), because many
 * 8-digit descriptions are just "Other".
 */
import { COMMON_ITEMS } from "./common-names";

export type HsnEntry = { id: string; code: string; description: string; kind: "HSN" | "SAC" };
export type HsnIndex = { codes: HsnEntry[]; words: { w: string; i: number }[]; size: number };
export type HsnHit = HsnEntry & { path: { code: string; description: string }[]; score: number; builtIn?: boolean; matchedName?: string };

/** First index whose key is >= target (arr sorted by key). */
export function lowerBound<T>(arr: readonly T[], target: string, key: (x: T) => string): number {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >>> 1; if (key(arr[mid]) < target) lo = mid + 1; else hi = mid; }
  return lo;
}
/** [lo, hi) of entries whose key starts with prefix. */
export function prefixRange<T>(arr: readonly T[], prefix: string, key: (x: T) => string): [number, number] {
  return [lowerBound(arr, prefix, key), lowerBound(arr, prefix + "￿", key)];
}

const STOP = new Set(["and", "the", "for", "with", "other", "others", "than", "not", "including", "whether", "or", "of", "in", "its", "their", "thereof", "used", "kind", "nes"]);
/** Lower-case word stems: hyphenated words also give their joined form ("t-shirts" → t, shirt, tshirt). */
export function words(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9-]+/)) {
    if (!raw) continue;
    const parts = raw.split("-").filter(Boolean);
    for (const p of parts.length > 1 ? [...parts, parts.join("")] : parts) {
      const w = stem(p);
      if (w.length >= 2 && !STOP.has(w)) out.push(w);
    }
  }
  return out;
}
export function stem(w: string): string {
  if (w.length > 4 && w.endsWith("ies")) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && /(ches|shes|sses|xes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

/**
 * Everyday names → words used in the official descriptions. Expands the search only; it never decides a code.
 * Kept short and conservative; a person still picks the code.
 */
export const SYNONYMS: Record<string, string[]> = {
  mobile: ["cellular", "telephone"], phone: ["telephone"], smartphone: ["cellular", "telephone"], laptop: ["data", "processing"], computer: ["data", "processing"],
  tv: ["television"], fridge: ["refrigerator"], ac: ["air", "conditioning"], bike: ["bicycle", "motorcycle"], car: ["motor", "car"],
  tshirt: ["t-shirt"], jeans: ["trouser", "denim"], saree: ["sari"], shoe: ["footwear"], chappal: ["footwear"], medicine: ["medicament"],
  tablet: ["tablet"], cement: ["cement"], tyre: ["tyre", "tire"], software: ["software"], consulting: ["consultancy", "consulting"],
  rent: ["rental", "leasing"], courier: ["courier"], transport: ["transport"], repair: ["repair", "maintenance"],
};

export function buildIndex(entries: readonly HsnEntry[]): HsnIndex {
  const codes = [...entries].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0));
  const pairs: { w: string; i: number }[] = [];
  codes.forEach((e, i) => { for (const w of new Set(words(e.description))) pairs.push({ w, i }); });
  pairs.sort((a, b) => (a.w < b.w ? -1 : a.w > b.w ? 1 : a.i - b.i));
  return { codes, words: pairs, size: codes.length };
}

function exact(index: HsnIndex, code: string): HsnEntry | null {
  const i = lowerBound(index.codes, code, (e) => e.code);
  return index.codes[i]?.code === code ? index.codes[i] : null;
}
/** Chapter (2), heading (4) and sub-heading (6) above a code, where they exist. */
export function pathOf(index: HsnIndex, code: string) {
  const out: { code: string; description: string }[] = [];
  for (const n of [2, 4, 6]) if (code.length > n) { const p = exact(index, code.slice(0, n)); if (p) out.push({ code: p.code, description: p.description }); }
  return out;
}

/**
 * Everyday names ("shoes", "mobile", "atta") → their HSN/SAC headings (common-names.ts). Every typed word must match a
 * word of the name (words of 3+ letters may be unfinished: "sho" → shoes). Exact name matches come first.
 * Uses the imported directory's entry and wording when present, else the built-in heading (builtIn: true).
 */
export function commonHits(index: HsnIndex, q: string, limit = 8): HsnHit[] {
  const qt = words(q);
  if (!qt.length) return [];
  const want = qt.join(" ");
  const found: { name: string; exact: boolean; order: number; codes: { code: string; description: string }[] }[] = [];
  COMMON_ITEMS.forEach((item, order) => {
    let best: { name: string; exact: boolean } | null = null;
    for (const name of item.names) {
      const nt = words(name);
      const ok = qt.every((t) => nt.some((w) => w === t || (t.length >= 3 && w.startsWith(t))));
      if (!ok) continue;
      const exact = nt.join(" ") === want;
      if (!best || (exact && !best.exact)) best = { name, exact };
    }
    if (best) found.push({ ...best, order, codes: item.headings });
  });
  found.sort((a, b) => Number(b.exact) - Number(a.exact) || a.order - b.order);
  const out: HsnHit[] = [], seen = new Set<string>();
  for (const f of found) for (const h of f.codes) {
    if (seen.has(h.code) || out.length >= limit) continue;
    seen.add(h.code);
    const e = exact(index, h.code);
    out.push(e
      ? { ...e, path: pathOf(index, e.code), score: f.exact ? 100 : 60, matchedName: f.name }
      : { id: `builtin:${h.code}`, code: h.code, description: h.description, kind: h.code.startsWith("99") ? "SAC" : "HSN", path: [], score: f.exact ? 100 : 60, builtIn: true, matchedName: f.name });
  }
  return out;
}

export function search(index: HsnIndex, q: string, limit = 15): HsnHit[] {
  const common = /^\s*\d/.test(q) ? [] : commonHits(index, q);
  const rest = searchDirectory(index, q, limit).filter((h) => !common.some((c) => c.code === h.code));
  return [...common, ...rest].slice(0, limit);
}

function searchDirectory(index: HsnIndex, q: string, limit: number): HsnHit[] {
  const query = q.trim().slice(0, 100);
  if (!query) return [];
  const digits = query.replace(/[\s.]/g, "");
  if (/^\d{1,8}$/.test(digits)) {
    const [lo, hi] = prefixRange(index.codes, digits, (e) => e.code);
    // Shorter codes first (the chapter or heading, then its items), then in code order.
    return index.codes.slice(lo, hi).sort((a, b) => a.code.length - b.code.length || (a.code < b.code ? -1 : 1)).slice(0, limit)
      .map((e) => ({ ...e, path: pathOf(index, e.code), score: 1 }));
  }
  const tokens = [...new Set(words(query))].slice(0, 6);
  if (!tokens.length) return [];
  const hits = new Map<number, { matched: number; exact: number }>();
  for (const t of tokens) {
    const variants = [t, ...(SYNONYMS[t] ?? []).flatMap(words)];
    const seen = new Map<number, boolean>(); // entry → exact word match?
    for (const v of variants) {
      const [lo, hi] = prefixRange(index.words, v, (p) => p.w);
      for (let k = lo; k < hi && k < lo + 5000; k++) { const p = index.words[k]; seen.set(p.i, (seen.get(p.i) ?? false) || p.w === v); }
    }
    for (const [i, ex] of seen) { const h = hits.get(i) ?? { matched: 0, exact: 0 }; h.matched++; if (ex) h.exact++; hits.set(i, h); }
  }
  const need = tokens.length;
  const all = [...hits].map(([i, h]) => {
    const e = index.codes[i];
    const score = (h.matched / need) * 10 + h.exact * 2 + (e.code.length >= 8 ? 1 : e.code.length >= 6 ? 0.6 : e.code.length >= 4 ? 0.3 : 0) - Math.min(e.description.length, 400) / 400;
    return { i, h, score };
  });
  // Prefer entries matching every word; fall back to partial matches only when nothing matches them all.
  const full = all.filter((x) => x.h.matched === need), pool = full.length ? full : all;
  return pool.sort((a, b) => b.score - a.score || (index.codes[a.i].code < index.codes[b.i].code ? -1 : 1)).slice(0, limit)
    .map(({ i, score }) => ({ ...index.codes[i], path: pathOf(index, index.codes[i].code), score: Math.round(score * 100) / 100 }));
}
