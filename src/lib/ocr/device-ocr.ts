"use client";
import { DEVICE_MAX_PAGES, type DevicePage } from "./device-pages";
import { textFromItems, usableLayer } from "@/lib/pdf-text";

/**
 * Reads a bill on the person's own device before it is uploaded (free hosting: no server CPU, no time limit, and the
 * image is not sent anywhere just to be read). Uses the same engines the server uses: tesseract.js for photos and
 * scanned pages, pdf.js for PDFs that carry their own text.
 *
 * Every engine file is served from this site (public/ocr, copied by scripts/copy-ocr-assets.mjs): no third-party CDN.
 * Returns null when the device cannot read the bill (old browser, missing files, too slow, too many pages); the upload
 * then goes ahead without text and the server reads it as far as OCR_SERVER_MODE allows.
 */
export type ReadProgress = { step: "loading" | "reading"; page: number; pages: number; fraction: number };

const ASSETS = "/ocr";
const TIME_LIMIT_MS = 120_000;
const MAX_LONG_EDGE = 2400; // big phone photos are scaled down first: faster, and no accuracy lost for printed bills
const PDF_TARGET_WIDTH = 1800;

type TWorker = { recognize: (img: HTMLCanvasElement | Blob) => Promise<{ data: { text?: string; confidence?: number } }>; terminate: () => Promise<unknown> };

export function canReadOnDevice(): boolean {
  return typeof window !== "undefined" && typeof WebAssembly === "object" && typeof Worker === "function" && typeof document?.createElement === "function";
}

export async function readOnDevice(file: File, onProgress?: (p: ReadProgress) => void): Promise<DevicePage[] | null> {
  if (!canReadOnDevice()) return null;
  let worker: TWorker | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const getWorker = async () => {
    if (worker) return worker;
    onProgress?.({ step: "loading", page: 0, pages: 0, fraction: 0 });
    const { createWorker } = await import("tesseract.js");
    const at = (p: string) => new URL(`${ASSETS}/${p}`, window.location.origin).href; // absolute: the worker resolves them
    worker = (await createWorker("eng", 1, {
      workerPath: at("worker.min.js"),
      corePath: at("core"),
      langPath: at("lang"),
      workerBlobURL: false,
      gzip: true,
      cacheMethod: "write", // the language file is kept in the browser's storage after the first use
    })) as unknown as TWorker;
    return worker;
  };
  const work = async (): Promise<DevicePage[] | null> => {
    if (file.type === "application/pdf") return readPdf(file, getWorker, onProgress);
    if (file.type === "image/jpeg" || file.type === "image/png") {
      onProgress?.({ step: "reading", page: 1, pages: 1, fraction: 0.1 });
      const canvas = await imageToCanvas(file);
      const w = await getWorker();
      const { data } = await w.recognize(canvas);
      onProgress?.({ step: "reading", page: 1, pages: 1, fraction: 1 });
      return [{ pageNo: 1, engine: "device:tesseract.js@7/eng", text: data.text ?? "", confidence: conf(data.confidence), width: canvas.width, height: canvas.height }];
    }
    return null;
  };
  try {
    return await Promise.race([
      work(),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), TIME_LIMIT_MS); }),
    ]);
  } catch {
    return null; // any failure on the device → the server reads it instead
  } finally {
    clearTimeout(timer);
    void (worker as TWorker | null)?.terminate().catch(() => undefined);
  }
}

const conf = (c: number | undefined) => (typeof c === "number" && Number.isFinite(c) ? Math.min(1, Math.max(0, c / 100)) : null);

async function imageToCanvas(file: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, MAX_LONG_EDGE / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(bmp.width * scale));
  c.height = Math.max(1, Math.round(bmp.height * scale));
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return c;
}

async function readPdf(file: File, getWorker: () => Promise<TWorker>, onProgress?: (p: ReadProgress) => void): Promise<DevicePage[] | null> {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = `${ASSETS}/pdf.worker.min.mjs`;
  const task = pdfjs.getDocument({
    ...({ isEvalSupported: false } as object),
    data: new Uint8Array(await file.arrayBuffer()), enableXfa: false, disableFontFace: true, stopAtErrors: true, verbosity: 0,
  });
  const doc = await task.promise;
  try {
    // Too many pages, or a password: let the server give its usual message.
    if (doc.numPages > DEVICE_MAX_PAGES) return null;
    const out: DevicePage[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      onProgress?.({ step: "reading", page: n, pages: doc.numPages, fraction: (n - 1) / doc.numPages });
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      const layer = usableLayer(textFromItems((await page.getTextContent()).items));
      if (layer) {
        out.push({ pageNo: n, engine: "device:pdf-text-layer", text: layer, confidence: 0.99, width: Math.round(base.width), height: Math.round(base.height) });
        continue;
      }
      const vp = page.getViewport({ scale: Math.min(3, PDF_TARGET_WIDTH / base.width) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(vp.width);
      canvas.height = Math.ceil(vp.height);
      await page.render({ canvasContext: canvas.getContext("2d")!, viewport: vp, canvas } as never).promise;
      const w = await getWorker();
      const { data } = await w.recognize(canvas);
      out.push({ pageNo: n, engine: "device:tesseract.js@7/eng", text: data.text ?? "", confidence: conf(data.confidence), width: canvas.width, height: canvas.height });
    }
    onProgress?.({ step: "reading", page: doc.numPages, pages: doc.numPages, fraction: 1 });
    return out;
  } finally {
    void task.destroy(); // frees the document and its worker resources
  }
}
