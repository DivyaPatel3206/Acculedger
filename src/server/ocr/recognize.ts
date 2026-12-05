import { OcrError, type OcrProvider, type PageResult } from "./types";
import { loadImageSize, pdfPages } from "./pdf";
import type { devicePagesSchema } from "@/lib/ocr/device-pages";
import type { z } from "zod";

export const MAX_PAGES = 10;
const MAX_PIXELS = 40_000_000;
const MIN_CHARS = 15;
const MIN_CONF = 0.3;

export const isReadable = (text: string, confidence: number | null) => text.replace(/\s/g, "").length >= MIN_CHARS && (confidence ?? 1) >= MIN_CONF;

/**
 * Where the server may read bills (OCR_SERVER_MODE). "full": anything. "images": single photos and PDFs that carry
 * their own text, but never renders a scanned PDF (the heavy part, too slow for a free serverless plan). "off": nothing.
 */
export type ServerOcrMode = "full" | "images" | "off";

/** Pages read on the person's device (already validated by devicePagesSchema) → the same shape the server produces. */
export function fromDevicePages(pages: z.output<typeof devicePagesSchema>): PageResult[] {
  const out: PageResult[] = pages.map((p) => ({ pageNo: p.pageNo, engine: p.engine, text: p.text, confidence: p.confidence, regions: [], width: p.width, height: p.height, readable: isReadable(p.text, p.confidence) }));
  if (!out.some((p) => p.readable)) throw new OcrError("UNREADABLE", "No readable text was found. Upload a sharper, upright image or PDF.");
  return out;
}

/**
 * FILE/PDF PROCESSING + OCR + TEXT EXTRACTION stages for one document. Returns per-page recognized text only; no field logic here.
 * PDFs with an embedded text layer use it directly (engine "pdf-text-layer"); scanned PDFs are rendered to images and OCR'd.
 */
export async function recognizeDocument(
  bytes: Buffer, mime: string, ocr: OcrProvider, signal?: AbortSignal, onStage?: (s: "FILE_PROCESSING" | "OCR" | "TEXT_EXTRACTION") => Promise<void> | void,
  mode: ServerOcrMode = "full",
): Promise<PageResult[]> {
  if (mode === "off") throw new OcrError("ENGINE_FAILURE", "This bill could not be read on your device, and this server does not read bills. Try again on a computer or a newer phone, or type the bill in.");
  await onStage?.("FILE_PROCESSING");
  const pages: PageResult[] = [];
  const done = (p: Omit<PageResult, "readable" | "engine">, engine: string): PageResult => ({
    ...p, engine, readable: isReadable(p.text, p.confidence),
  });
  if (mime === "application/pdf") {
    const doc = await pdfPages(bytes, MAX_PAGES);
    await onStage?.("OCR");
    for (const pg of doc) {
      if (signal?.aborted) throw new OcrError("TIMEOUT", "Processing timed out");
      if (pg.textLayer) pages.push(done({ pageNo: pg.pageNo, text: pg.textLayer, confidence: 0.99, regions: [], width: pg.width, height: pg.height }, "pdf-text-layer"));
      else if (mode !== "full") throw new OcrError("ENGINE_FAILURE", "This scanned PDF could not be read on your device, and this server does not read scanned PDFs. Try again on a computer, or upload a photo of each page.");
      else {
        const png = await pg.renderPng();
        pages.push(done({ pageNo: pg.pageNo, ...(await safeOcr(ocr, png, signal)) }, ocr.id));
      }
    }
  } else {
    const { width, height } = await loadImageSize(bytes);
    if (width * height > MAX_PIXELS) throw new OcrError("IMAGE_TOO_LARGE", "Image resolution is too large to process safely.");
    await onStage?.("OCR");
    pages.push(done({ pageNo: 1, ...(await safeOcr(ocr, bytes, signal)) }, ocr.id));
  }
  await onStage?.("TEXT_EXTRACTION");
  if (!pages.some((p) => p.readable)) throw new OcrError("UNREADABLE", "No readable text was found. Upload a sharper, upright image or PDF.");
  return pages;
}
async function safeOcr(ocr: OcrProvider, img: Buffer, signal?: AbortSignal) {
  try {
    return await ocr.recognize(img, signal);
  } catch (e) {
    if (e instanceof OcrError) throw e;
    throw new OcrError("ENGINE_FAILURE", `OCR engine failed: ${(e as Error).message}`.slice(0, 300));
  }
}
