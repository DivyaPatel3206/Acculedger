import { OcrError } from "./types";
import { textFromItems, usableLayer } from "@/lib/pdf-text";

export type PdfPage = { pageNo: number; width: number; height: number; textLayer: string | null; renderPng: () => Promise<Buffer> };
const TARGET_WIDTH = 1800;

export async function loadImageSize(bytes: Buffer) {
  const { loadImage } = await import("@napi-rs/canvas");
  try {
    const img = await loadImage(bytes);
    return { width: img.width, height: img.height };
  } catch {
    throw new OcrError("UNREADABLE", "The image could not be decoded.");
  }
}

/** Parses a PDF with scripting and eval disabled and no external fetches. Rendering is lazy and per page. */
export async function pdfPages(bytes: Buffer, maxPages: number): Promise<PdfPage[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  let doc;
  try {
    doc = await pdfjs.getDocument({ // safety flags below; isEvalSupported is a runtime option missing from the typings
      ...({ isEvalSupported: false } as object),
      data: new Uint8Array(bytes), enableXfa: false, useSystemFonts: false,
      disableFontFace: true, stopAtErrors: true, verbosity: 0,
    }).promise;
  } catch (e) {
    const n = (e as { name?: string }).name;
    throw new OcrError(n === "PasswordException" ? "PDF_ENCRYPTED" : "PDF_INVALID", n === "PasswordException" ? "Password-protected PDFs are not supported." : "The PDF is damaged or not a valid PDF.");
  }
  if (doc.numPages > maxPages) throw new OcrError("TOO_MANY_PAGES", `PDF has ${doc.numPages} pages; the limit is ${maxPages}.`);
  const out: PdfPage[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const tc = await page.getTextContent();
    const text = textFromItems(tc.items);
    out.push({
      pageNo: n, width: Math.round(base.width), height: Math.round(base.height),
      textLayer: usableLayer(text),
      renderPng: async () => {
        const { createCanvas } = await import("@napi-rs/canvas");
        const vp = page.getViewport({ scale: Math.min(3, TARGET_WIDTH / base.width) });
        const canvas = createCanvas(Math.ceil(vp.width), Math.ceil(vp.height));
        await page.render({ canvasContext: canvas.getContext("2d") as never, viewport: vp, canvas: canvas as never }).promise;
        return canvas.toBuffer("image/png");
      },
    });
  }
  return out;
}
