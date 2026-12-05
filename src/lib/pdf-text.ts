/**
 * Turns a PDF page's text items into lines (grouped by y position, sorted left to right). Shared by the server reader
 * (src/server/ocr/pdf.ts) and the on-device reader (src/lib/ocr/device-ocr.ts) so both produce the same text.
 */
export type PdfTextItem = { str?: string; transform?: number[] };
export const MIN_LAYER_CHARS = 40;

export function textFromItems(items: readonly unknown[]): string {
  const rows = new Map<number, { x: number; s: string }[]>();
  for (const raw of items) {
    const it = raw as PdfTextItem;
    if (typeof it.str !== "string" || !it.str.trim() || !Array.isArray(it.transform)) continue;
    const y = Math.round(it.transform[5] / 3);
    (rows.get(y) ?? rows.set(y, []).get(y)!).push({ x: it.transform[4], s: it.str });
  }
  return [...rows.entries()].sort((a, b) => b[0] - a[0]).map(([, r]) => r.sort((a, b) => a.x - b.x).map((c) => c.s).join("  ")).join("\n");
}
/** A text layer counts only when it holds enough characters to be a real bill, not a stray stamp. */
export const usableLayer = (text: string): string | null => (text.replace(/\s/g, "").length >= MIN_LAYER_CHARS ? text : null);
