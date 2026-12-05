/**
 * HSN/SAC master CSV parser for scripts/import-hsn.ts. Pure. Accepts the columns below (header names are matched
 * case-insensitively; common aliases from published spreadsheets are recognised). Convert the official .xlsx to CSV
 * (UTF-8) first. Rates are optional: the HSN directory itself does not carry GST rates.
 *   code | hsn_code | hsn | sac        (required, 2–8 digits)
 *   description | desc | description_of_goods (required)
 *   kind (HSN|SAC; default: SAC when the code starts with 99, else HSN)
 *   effective_from, effective_to (YYYY-MM-DD, optional)
 *   gst_rate (percent, optional, e.g. 18 or 0.25)
 */
export type HsnRow = { code: string; description: string; kind: "HSN" | "SAC"; gstRateBp: number | null; effectiveFrom: string | null; effectiveTo: string | null };
export type ParseResult = { rows: HsnRow[]; errors: { line: number; message: string }[] };

export function splitCsv(text: string): string[][] {
  const out: string[][] = []; let row: string[] = []; let cell = ""; let q = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && s[i + 1] === "\n") i++; row.push(cell); out.push(row); row = []; cell = ""; }
    else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); out.push(row); }
  return out.filter((r) => r.some((c) => c.trim() !== ""));
}
const ALIASES: Record<string, string> = { code: "code", hsn_code: "code", hsn: "code", sac: "code", sac_code: "code", "hsn/sac": "code", description: "description", desc: "description", description_of_goods: "description", kind: "kind", type: "kind", effective_from: "effectiveFrom", effective_to: "effectiveTo", gst_rate: "gstRate", rate: "gstRate" };
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function parseHsnCsv(text: string): ParseResult {
  const lines = splitCsv(text);
  const errors: ParseResult["errors"] = [];
  if (lines.length === 0) return { rows: [], errors: [{ line: 1, message: "empty file" }] };
  const header = lines[0].map((h) => ALIASES[h.trim().toLowerCase().replace(/\s+/g, "_")] ?? null);
  if (!header.includes("code") || !header.includes("description")) return { rows: [], errors: [{ line: 1, message: "header must include code and description columns" }] };
  const seen = new Map<string, number>();
  const rows: HsnRow[] = [];
  lines.slice(1).forEach((cells, i) => {
    const line = i + 2, get = (k: string) => { const j = header.indexOf(k); return j >= 0 ? (cells[j] ?? "").trim() : ""; };
    const code = get("code").replace(/\s+/g, ""), description = get("description").replace(/\s+/g, " ");
    if (!/^\d{2,8}$/.test(code)) return void errors.push({ line, message: `invalid code "${code}"` });
    if (!description) return void errors.push({ line, message: `code ${code} has no description` });
    if (seen.has(code)) return void errors.push({ line, message: `duplicate code ${code} (first on line ${seen.get(code)})` });
    const k = get("kind").toUpperCase();
    const kind = k === "HSN" || k === "SAC" ? k : code.startsWith("99") ? "SAC" : "HSN";
    const rateRaw = get("gstRate").replace("%", "");
    let gstRateBp: number | null = null;
    if (rateRaw) {
      const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(rateRaw);
      if (!m || Number(m[1]) > 100) return void errors.push({ line, message: `invalid rate "${rateRaw}"` });
      gstRateBp = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
    }
    const ef = get("effectiveFrom") || null, et = get("effectiveTo") || null;
    if ((ef && !DATE.test(ef)) || (et && !DATE.test(et))) return void errors.push({ line, message: "dates must be YYYY-MM-DD" });
    if (ef && et && et < ef) return void errors.push({ line, message: "effective_to before effective_from" });
    seen.set(code, line);
    rows.push({ code, description, kind, gstRateBp, effectiveFrom: ef, effectiveTo: et });
  });
  return { rows, errors };
}

/**
 * Day 9: the official "HSN Directory in Excel Format" (GST portal → Services → User Services → Search HSN Code →
 * Download). One sheet for goods (HSN) and one for services (SAC); the header row is found in each sheet by its column
 * names (e.g. HSN_CD / HSN_Description, SAC_CD / SAC_Description). Excel stores codes as numbers, which drops the leading
 * zero of chapters 01–09: HSN codes always have an even number of digits, so an odd-length code gets its zero back.
 */
export function normaliseCode(raw: string): string {
  let c = raw.trim().replace(/\.0+$/, "").replace(/[\s.]/g, "");
  if (/^\d+$/.test(c) && c.length % 2 === 1 && c.length <= 7) c = `0${c}`;
  return c;
}
const isCodeHeader = (h: string) => /^(hsn|sac)(_?(cd|code|no))?$|^(hsn|sac)[ /_-]*(sac[ _]*)?code$|^code$/i.test(h.trim());
const isDescHeader = (h: string) => /desc/i.test(h);

export function parseHsnSheets(sheets: { name: string; rows: string[][] }[]): ParseResult & { sheets: { name: string; rows: number }[] } {
  const rows: HsnRow[] = [], errors: ParseResult["errors"] = [], seen = new Set<string>(), used: { name: string; rows: number }[] = [];
  for (const sh of sheets) {
    const at = sh.rows.findIndex((r, i) => i < 20 && r.some(isCodeHeader) && r.some(isDescHeader));
    if (at < 0) continue;
    const ci = sh.rows[at].findIndex(isCodeHeader), di = sh.rows[at].findIndex(isDescHeader);
    const sheetKind = /sac|service/i.test(sh.name) || /sac/i.test(sh.rows[at][ci]) ? "SAC" : null;
    let n = 0;
    sh.rows.slice(at + 1).forEach((cells, i) => {
      const line = at + i + 2, rawCode = (cells[ci] ?? "").trim(), description = (cells[di] ?? "").replace(/\s+/g, " ").trim();
      if (!rawCode && !description) return;
      const code = sheetKind === "SAC" ? rawCode.replace(/\.0+$/, "").replace(/\s/g, "") : normaliseCode(rawCode);
      if (!/^\d{2,8}$/.test(code)) return void errors.push({ line, message: `${sh.name}: invalid code "${rawCode}"` });
      if (!description) return void errors.push({ line, message: `${sh.name}: code ${code} has no description` });
      if (seen.has(code)) return void errors.push({ line, message: `${sh.name}: duplicate code ${code}` });
      seen.add(code); n++;
      rows.push({ code, description: description.slice(0, 2000), kind: sheetKind ?? (code.startsWith("99") ? "SAC" : "HSN"), gstRateBp: null, effectiveFrom: null, effectiveTo: null });
    });
    used.push({ name: sh.name, rows: n });
  }
  if (!used.length) errors.push({ line: 1, message: "no sheet with a code column and a description column was found" });
  return { rows, errors, sheets: used };
}
