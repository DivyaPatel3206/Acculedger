/**
 * One CSV cell. Quotes when needed and neutralises spreadsheet formulas (CSV/formula injection): a cell starting with
 * = + - @ TAB or CR is prefixed with an apostrophe so Excel/Sheets treat it as text.
 */
export function csvCell(v: unknown): string {
  let s = v == null ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
