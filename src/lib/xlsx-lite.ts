/**
 * Minimal .xlsx reader (Day 9) for importing official spreadsheets without a third-party dependency.
 * Reads: the zip container (stored or deflated entries), the workbook's sheet list, shared strings, and cell values
 * (shared string, inline string, formula string, number, boolean). Ignores styles, dates-as-serials, merged cells.
 * Untrusted input: entry count, entry size and total inflated size are capped.
 */
import { inflateRawSync } from "node:zlib";

const MAX_ENTRIES = 2000, MAX_ENTRY_BYTES = 200 * 1024 * 1024, MAX_TOTAL_BYTES = 400 * 1024 * 1024;

export function readZip(buf: Buffer): Map<string, Buffer> {
  // End of central directory: signature 0x06054b50, searched from the end (comment up to 64 KiB).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("Not a zip/xlsx file.");
  const count = buf.readUInt16LE(eocd + 10), cdOffset = buf.readUInt32LE(eocd + 16);
  if (count > MAX_ENTRIES) throw new Error("Too many entries in the file.");
  const out = new Map<string, Buffer>(); let p = cdOffset, total = 0;
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Corrupt zip directory.");
    const method = buf.readUInt16LE(p + 10), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32), local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    p += 46 + nameLen + extraLen + commentLen;
    if (usize > MAX_ENTRY_BYTES || (total += usize) > MAX_TOTAL_BYTES) throw new Error("The file is too large once unpacked.");
    if (buf.readUInt32LE(local) !== 0x04034b50) throw new Error("Corrupt zip entry.");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + csize);
    if (method === 0) out.set(name, Buffer.from(raw));
    else if (method === 8) out.set(name, inflateRawSync(raw, { maxOutputLength: MAX_ENTRY_BYTES }));
    // other methods (encrypted, deflate64…) are skipped
  }
  return out;
}

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
export const unescapeXml = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e: string) =>
  e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : ENT[e.toLowerCase()]);
const textOf = (xml: string) => unescapeXml([...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(""));
const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null;

/** Column letters → 0-based index ("A" → 0, "AA" → 26). */
export const colIndex = (ref: string) => [...ref.replace(/\d+/g, "")].reduce((a, c) => a * 26 + (c.charCodeAt(0) - 64), 0) - 1;

export type Sheet = { name: string; rows: string[][] };

export function readXlsx(buf: Buffer): Sheet[] {
  const z = readZip(buf), s = (k: string) => z.get(k)?.toString("utf8") ?? "";
  const shared = [...s("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]));
  const rels = new Map([...s("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)].map((m) => [attr(m[0], "Id"), attr(m[0], "Target")]));
  const sheets: Sheet[] = [];
  for (const m of s("xl/workbook.xml").matchAll(/<sheet\b[^>]*>/g)) {
    const name = unescapeXml(attr(m[0], "name") ?? ""), rid = attr(m[0], "r:id");
    let target = (rid && rels.get(rid)) || "";
    target = target.startsWith("/") ? target.slice(1) : `xl/${target.replace(/^\.\//, "")}`;
    const xml = s(target);
    if (!xml) continue;
    const rows: string[][] = [];
    for (const r of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
      const row: string[] = [];
      for (const c of r[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = attr(c[1], "r"), t = attr(c[1], "t"), inner = c[2] ?? "";
        const v = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1];
        const val = t === "s" ? shared[Number(v)] ?? "" : t === "inlineStr" ? textOf(inner) : t === "b" ? (v === "1" ? "TRUE" : "FALSE") : unescapeXml(v ?? "");
        const i = ref ? colIndex(ref) : row.length;
        while (row.length < i) row.push("");
        row[i] = val;
      }
      rows.push(row);
    }
    sheets.push({ name, rows });
  }
  return sheets;
}
