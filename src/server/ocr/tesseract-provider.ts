import path from "node:path";
import { createRequire } from "node:module";
import type { OcrProvider, Recognized, Region } from "./types";

/**
 * Tesseract (tesseract.js, WASM, LSTM "best_int" English model from @tesseract.js-data/eng). Runs in-process; no data leaves the server.
 * Limits: printed Latin text only; weak on handwriting, skewed/rotated photos, low-resolution scans, and Hindi/regional scripts.
 * Its confidence is the engine's own word-level score, not a calibrated probability.
 */
export class TesseractProvider implements OcrProvider {
  readonly id = "tesseract.js@7/eng-best-int";
  private worker?: Promise<import("tesseract.js").Worker>;
  private get() {
    return (this.worker ??= (async () => {
      const { createWorker } = await import("tesseract.js");
      const req = createRequire(import.meta.url);
      const langPath = path.join(path.dirname(req.resolve("@tesseract.js-data/eng/package.json")), "4.0.0_best_int");
      return createWorker("eng", 1, { langPath, gzip: true, cacheMethod: "none" });
    })());
  }
  async recognize(image: Buffer, signal?: AbortSignal): Promise<Recognized> {
    const w = await this.get();
    if (signal?.aborted) throw new Error("aborted");
    const { data } = await w.recognize(image, {}, { blocks: true });
    const regions: Region[] = [];
    for (const b of data.blocks ?? [])
      for (const p of b.paragraphs)
        for (const l of p.lines)
          for (const wd of l.words)
            regions.push({ text: wd.text, confidence: wd.confidence / 100, bbox: [wd.bbox.x0, wd.bbox.y0, wd.bbox.x1, wd.bbox.y1] });
    const maxX = Math.max(0, ...regions.map((r) => r.bbox[2])), maxY = Math.max(0, ...regions.map((r) => r.bbox[3]));
    return { text: data.text ?? "", confidence: data.confidence != null ? data.confidence / 100 : null, regions, width: maxX, height: maxY };
  }
  async terminate() {
    if (this.worker) await (await this.worker).terminate();
    this.worker = undefined;
  }
}
