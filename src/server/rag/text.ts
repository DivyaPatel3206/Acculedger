/**
 * Text processing for the knowledge base. Pure.
 *  - normalize(): unicode/whitespace cleanup, OCR hyphenation repair, control-character removal
 *  - mask(): PAN, GSTIN, bank account, IFSC, Aadhaar, card-like numbers, phone and email are masked BEFORE anything is
 *    chunked, embedded, logged or sent to a model (full values are never stored in the knowledge base)
 *  - chunk(): paragraph/sentence-aware chunks with overlap, page numbers kept, token estimate per chunk
 */
import { createHash } from "node:crypto";

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
/** Rough token estimate (≈ 4 characters per token for English/number-heavy text). Used for budgets, not billing. */
export const estimateTokens = (s: string) => Math.ceil(s.length / 4);

export function normalize(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u200B-\u200F\u2028\u2029\uFEFF]/g, " ")
    .replace(/\r\n?/g, "\n")
    .replace(/(\w)-\n(\w)/g, "$1$2") // OCR line-break hyphenation
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type MaskKind = "GSTIN" | "PAN" | "AADHAAR" | "CARD" | "BANK_ACCOUNT" | "IFSC" | "PHONE" | "EMAIL";
const keep = (s: string, head: number, tail: number) => s.slice(0, head) + "•".repeat(Math.max(0, s.length - head - tail)) + s.slice(s.length - tail);
/** Masks sensitive identifiers. Returns the masked text and which kinds were found (for logging counts, not values). */
export function mask(text: string): { text: string; found: MaskKind[] } {
  const found = new Set<MaskKind>();
  const hit = (k: MaskKind, f: (m: string) => string) => (m: string) => { found.add(k); return f(m); };
  let t = text;
  t = t.replace(/\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g, hit("GSTIN", (m) => keep(m, 2, 3)));      // state + last 3 kept
  t = t.replace(/\b[A-Z]{5}\d{4}[A-Z]\b/g, hit("PAN", (m) => keep(m, 0, 2)));
  t = t.replace(/\b[A-Z]{4}0[A-Z0-9]{6}\b/g, hit("IFSC", (m) => keep(m, 4, 0)));                         // bank code kept, branch hidden
  t = t.replace(/\b\d{4}[ -]\d{4}[ -]\d{4}[ -]\d{4}\b/g, hit("CARD", (m) => "•••• •••• •••• " + m.slice(-4)));
  t = t.replace(/\b[2-9]\d{3}[ -]?\d{4}[ -]?\d{4}\b(?![\d.])/g, hit("AADHAAR", (m) => "•••• •••• " + m.replace(/\D/g, "").slice(-4)));
  t = t.replace(/\b((?:a\/c|acct|account|ac)\s*(?:no\.?|number|#)?\s*[:.-]?\s*)(\d{9,18})\b/gi, (_, p: string, n: string) => { found.add("BANK_ACCOUNT"); return p + keep(n, 0, 4); });
  t = t.replace(/(?<![\d.₹])(?:\+91[ -]?|0)?[6-9]\d{4}[ -]?\d{5}\b(?![\d.])/g, hit("PHONE", (m) => "••••••" + m.replace(/\D/g, "").slice(-4)));
  t = t.replace(/\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g, (_, a: string, d: string) => { found.add("EMAIL"); return `${a}•••@${d}`; });
  return { text: t, found: [...found] };
}

export type Page = { page: number | null; text: string; section?: string | null };
export type Chunk = { index: number; page: number | null; section: string | null; content: string; tokenCount: number; contentHash: string };

/**
 * Splits pages into chunks of at most `maxTokens` (estimated), breaking on paragraphs, then sentences, then words,
 * and carrying `overlapTokens` of trailing text into the next chunk of the same page. Chunks never span pages, so
 * every citation can name its page.
 */
export function chunk(pages: readonly Page[], opts: { maxTokens?: number; overlapTokens?: number } = {}): Chunk[] {
  const max = Math.max(40, opts.maxTokens ?? 350), overlap = Math.min(Math.floor(max / 3), Math.max(0, opts.overlapTokens ?? 40));
  const out: Chunk[] = [];
  for (const p of pages) {
    const text = p.text.trim();
    if (!text) continue;
    const units = text.split(/\n{2,}/).flatMap((para) => (estimateTokens(para) <= max ? [para] : para.split(/(?<=[.!?;:])\s+|\n/).flatMap((s) => (estimateTokens(s) <= max ? [s] : splitWords(s, max)))));
    let cur = "";
    const flush = () => {
      const c = cur.trim();
      if (!c) return;
      out.push({ index: out.length, page: p.page, section: p.section ?? null, content: c, tokenCount: estimateTokens(c), contentHash: sha256(c) });
      const tail = c.slice(Math.max(0, c.length - overlap * 4));
      cur = overlap > 0 ? tail.slice(tail.indexOf(" ") + 1) : "";
    };
    for (const u of units) {
      if (estimateTokens(cur + "\n" + u) > max && cur.trim()) flush();
      cur = cur ? `${cur}\n${u}` : u;
    }
    const before = out.length;
    flush();
    if (out.length > before && out.length >= 2 && out[out.length - 1].page === p.page && out[out.length - 2].content.endsWith(out[out.length - 1].content)) out.pop(); // pure-overlap tail
  }
  return out.map((c, i) => ({ ...c, index: i }));
}
function splitWords(s: string, max: number): string[] {
  const words = s.split(/\s+/), out: string[] = [];
  let cur = "";
  const pieces = words.flatMap((w) => (w.length > max * 4 ? w.match(new RegExp(`.{1,${max * 4}}`, "g"))! : [w]));
  for (const w of pieces) {
    if (estimateTokens(cur + " " + w) > max && cur) { out.push(cur); cur = ""; }
    cur = cur ? `${cur} ${w}` : w;
  }
  if (cur) out.push(cur);
  return out;
}
