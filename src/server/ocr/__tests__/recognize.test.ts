import { describe, expect, it } from "vitest";
import { createCanvas } from "@napi-rs/canvas";
import { recognizeDocument } from "../recognize";
import { OcrError, type OcrProvider } from "../types";

const png = () => createCanvas(40, 40).toBuffer("image/png");
const provider = (fn: () => Promise<{ text: string; confidence: number | null }>): OcrProvider => ({
  id: "fake", recognize: async () => ({ ...(await fn()), regions: [], width: 40, height: 40 }),
});
describe("recognizeDocument (OCR stage only)", () => {
  it("returns recognized text per page without any field logic", async () => {
    const pages = await recognizeDocument(png(), "image/png", provider(async () => ({ text: "Invoice No: 1 Grand Total 100.00", confidence: 0.9 })));
    expect(pages).toHaveLength(1); expect(pages[0]).toMatchObject({ pageNo: 1, engine: "fake", readable: true });
  });
  it("fails as UNREADABLE for blank or low-confidence output", async () => {
    await expect(recognizeDocument(png(), "image/png", provider(async () => ({ text: "  ", confidence: 0.1 })))).rejects.toMatchObject({ code: "UNREADABLE" });
    await expect(recognizeDocument(png(), "image/png", provider(async () => ({ text: "x".repeat(50), confidence: 0.1 })))).rejects.toMatchObject({ code: "UNREADABLE" });
  });
  it("wraps engine crashes as ENGINE_FAILURE", async () => {
    await expect(recognizeDocument(png(), "image/png", provider(async () => { throw new Error("boom"); }))).rejects.toMatchObject({ code: "ENGINE_FAILURE" });
  });
  it("rejects corrupt images and PDFs safely", async () => {
    await expect(recognizeDocument(Buffer.from("not an image"), "image/png", provider(async () => ({ text: "", confidence: 1 })))).rejects.toBeInstanceOf(OcrError);
    await expect(recognizeDocument(Buffer.from("%PDF-1.4 garbage"), "application/pdf", provider(async () => ({ text: "", confidence: 1 })))).rejects.toMatchObject({ code: "PDF_INVALID" });
  });
});
