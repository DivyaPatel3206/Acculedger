/**
 * A small translator over nested message files (the same shape next-intl uses, so the files can move to it later).
 * - t("home.greeting", { name }) fills {name}.
 * - Plurals: keys ending in "_one" / "_other"; t("bills.count", { count: 3 }) picks by count (Hindi and Gujarati
 *   follow the same one/other split for whole numbers as English for these labels).
 * - A missing key falls back to English, then to the key itself, so a screen never shows a blank.
 * Amounts, dates and GST terms (GSTIN, HSN, GSTR-1) are passed in as already formatted values and stay as they are.
 */
export type Messages = { [k: string]: string | Messages };
export type Vars = Record<string, string | number>;

function lookup(m: Messages | undefined, key: string): string | undefined {
  let cur: string | Messages | undefined = m;
  for (const p of key.split(".")) { if (!cur || typeof cur === "string") return undefined; cur = cur[p]; }
  return typeof cur === "string" ? cur : undefined;
}
const fill = (s: string, v?: Vars) => (v ? s.replace(/\{(\w+)\}/g, (_, k) => (k in v ? String(v[k]) : `{${k}}`)) : s);

export function translator(messages: Messages, fallback: Messages) {
  const get = (key: string) => lookup(messages, key) ?? lookup(fallback, key);
  return function t(key: string, vars?: Vars): string {
    if (vars && typeof vars.count === "number") {
      const k = `${key}_${vars.count === 1 ? "one" : "other"}`;
      const s = get(k);
      if (s !== undefined) return fill(s, vars);
    }
    return fill(get(key) ?? key, vars);
  };
}
export type T = ReturnType<typeof translator>;

/** Keys present in English but missing from another file: used by a test so no screen silently falls back. */
export function missingKeys(base: Messages, other: Messages, prefix = ""): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(base)) {
    if (k.startsWith("_")) continue;
    const key = prefix ? `${prefix}.${k}` : k;
    const o = other[k];
    if (typeof v === "string") { if (typeof o !== "string" || !o.trim()) out.push(key); }
    else if (!o || typeof o === "string") out.push(key);
    else out.push(...missingKeys(v, o, key));
  }
  return out;
}
/** Placeholders must survive translation exactly ({amount} in English must be {amount} in Hindi). */
export function placeholderMismatches(base: Messages, other: Messages, prefix = ""): string[] {
  const out: string[] = [];
  const ph = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
  for (const [k, v] of Object.entries(base)) {
    if (k.startsWith("_")) continue;
    const key = prefix ? `${prefix}.${k}` : k, o = other[k];
    if (typeof v === "string") { if (typeof o === "string" && ph(o) !== ph(v)) out.push(key); }
    else if (o && typeof o !== "string") out.push(...placeholderMismatches(v, o, key));
  }
  return out;
}
