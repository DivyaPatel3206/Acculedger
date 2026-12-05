/**
 * Grounding checks on model output, and the deterministic extractive answer used when there is no model,
 * the model fails, or its answer does not pass validation. Pure.
 */
import type { Citation, Fact, RetrievedChunk } from "./context";

/** Numbers that carry meaning: anything with ₹ or %, or with 3+ significant digits. Dates, years and small counts are ignored. */
export function significantNumbers(s: string): number[] {
  const out: number[] = [];
  const re = /(₹\s?)?(-?\d[\d,]*(?:\.\d+)?)(\s?%| ?(?:lakh|crore|cr|k)\b)?/gi;
  for (const m of s.matchAll(re)) {
    const raw = m[2].replace(/,+$/, ""), before = s.slice(Math.max(0, m.index! - 1), m.index!), after = s.slice(m.index! + m[0].length, m.index! + m[0].length + 1);
    if (/[A-Za-z\-/]/.test(before) || /[\-/][0-9]/.test(after + s.slice(m.index! + m[0].length + 1, m.index! + m[0].length + 2))) continue; // part of an id or date
    const n = Number(raw.replace(/,/g, ""));
    if (!Number.isFinite(n)) continue;
    if (!m[1] && !m[3] && (Math.abs(n) < 100 || (/^\d{4}$/.test(raw) && n >= 1900 && n <= 2100))) continue;
    const unit = (m[3] ?? "").trim().toLowerCase();
    out.push(unit === "lakh" ? n * 1e5 : unit === "crore" || unit === "cr" ? n * 1e7 : unit === "k" ? n * 1e3 : n);
  }
  return out;
}

export type Validation = { ok: boolean; problems: string[]; unknownCitations: string[]; ungroundedNumbers: number[] };

/**
 * An answer is accepted only if every citation id exists and every significant number appears in the facts
 * (or verbatim in the quoted documents / the question). Anything else falls back to the extractive answer.
 */
export function validateAnswer(answer: string, citations: readonly Citation[], facts: readonly Fact[], chunks: readonly RetrievedChunk[], question: string): Validation {
  const ids = new Set(citations.map((c) => c.id));
  const cited = [...answer.matchAll(/\[([FD]\d{1,3})\]/g)].map((m) => m[1]);
  const unknownCitations = [...new Set(cited.filter((c) => !ids.has(c)))];
  const allowed = new Set<string>();
  const addAll = (s: string) => significantNumbers(s).forEach((n) => allowed.add(key(n)));
  facts.forEach((f) => { f.numbers.forEach((n) => allowed.add(key(n))); addAll(f.text); });
  chunks.forEach((c) => addAll(c.content));
  addAll(question);
  const ungroundedNumbers = significantNumbers(answer).filter((n) => !allowed.has(key(n)));
  const problems: string[] = [];
  if (!answer.trim()) problems.push("empty answer");
  if (unknownCitations.length) problems.push(`unknown citations: ${unknownCitations.join(", ")}`);
  if (ungroundedNumbers.length) problems.push(`numbers not found in sources: ${ungroundedNumbers.slice(0, 5).join(", ")}`);
  if ((facts.length || chunks.length) && cited.length === 0) problems.push("no citations");
  if (/\b(i have|i've) (paid|transferred|approved|filed|updated|changed|marked|deleted)\b/i.test(answer)) problems.push("claims an action");
  return { ok: problems.length === 0, problems, unknownCitations, ungroundedNumbers };
}
const key = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

export const UNAVAILABLE = "I could not find this information in your organization's records or documents, so I can't answer it. Try rephrasing, choosing a different period, or uploading the relevant document.";

/** Deterministic answer built only from facts and document excerpts — used without a model or on validation failure. */
export function extractiveAnswer(facts: readonly Fact[], chunks: readonly RetrievedChunk[]): string {
  if (!facts.length && !chunks.length) return UNAVAILABLE;
  const lines: string[] = [];
  for (const f of facts) lines.push(`${f.label}: ${f.text} [${f.id}]`);
  if (chunks.length) {
    lines.push(facts.length ? "\nRelated documents:" : "Relevant passages from your documents:");
    chunks.slice(0, 3).forEach((c, i) => lines.push(`• ${c.title}${c.page ? `, page ${c.page}` : ""}: "${excerpt(c.content)}" [D${i + 1}]`));
  }
  return lines.join("\n");
}
const excerpt = (s: string) => { const t = s.replace(/\s+/g, " ").trim(); return t.length > 220 ? `${t.slice(0, 217)}…` : t; };
