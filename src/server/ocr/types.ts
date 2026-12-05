export type Region = { text: string; confidence: number; bbox: [number, number, number, number] };
export type Recognized = { text: string; confidence: number | null; regions: Region[]; width: number; height: number };
/** Text recognition ONLY. Understanding which text is the invoice number or total is done later by the field extractor. */
export interface OcrProvider {
  readonly id: string;
  recognize(image: Buffer, signal?: AbortSignal): Promise<Recognized>;
}
export type PageResult = Recognized & { pageNo: number; engine: string; readable: boolean };
export class OcrError extends Error {
  constructor(public code: "UNREADABLE" | "PDF_INVALID" | "PDF_ENCRYPTED" | "TOO_MANY_PAGES" | "IMAGE_TOO_LARGE" | "TIMEOUT" | "ENGINE_FAILURE", message: string) {
    super(message);
    this.name = "OcrError";
  }
}
