const MONTHS = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
/** "₹ 1,23,456.5" -> 12345650 paise. String arithmetic only (no floats). null if not a clean amount. */
export function parseMoneyToPaise(raw: string): number | null {
  const t = raw.replace(/[₹,\s]|rs\.?|inr/gi, "");
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
}
export const isValidIsoDate = (s: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
};
/** dd/mm/yyyy, dd-mm-yyyy, dd.mm.yyyy, dd Mon yyyy, yyyy-mm-dd -> YYYY-MM-DD, else null. Day-first (Indian convention). */
export function parseDate(raw: string): string | null {
  const t = raw.trim().replace(/,/g, "");
  let y: number, mo: number, d: number, m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t))) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4}|\d{2})$/.exec(t)))
    [d, mo, y] = [+m[1], +m[2], m[3].length === 2 ? 2000 + +m[3] : +m[3]];
  else if ((m = /^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ -](\d{4})$/.exec(t))) {
    const i = MONTHS.indexOf(m[2].toLowerCase());
    if (i < 0) return null;
    [d, mo, y] = [+m[1], i + 1, +m[3]];
  } else return null;
  const iso = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return isValidIsoDate(iso) ? iso : null;
}
export const fmtPaise = (p: number) => `₹${(p / 100).toFixed(2)}`;
