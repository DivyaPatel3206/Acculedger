import { z } from "zod";

/**
 * Text read from a bill on the person's own device (browser OCR), sent with the upload.
 *
 * Trust: this text comes from the uploader's browser, so it is treated exactly like text the uploader typed. The bill
 * still goes through the same field extraction, validation and duplicate checks, a person still checks it before it is
 * recorded, and auto-confirm never confirms a bill read on a device (src/server/automation/auto-confirm.ts).
 * The uploaded file itself is stored as before, so the original can always be opened and compared.
 */
export const DEVICE_ENGINES = ["device:tesseract.js@7/eng", "device:pdf-text-layer"] as const;
export type DeviceEngine = (typeof DEVICE_ENGINES)[number];
export const DEVICE_MAX_PAGES = 10;
const MAX_PAGE_CHARS = 60_000;
const MAX_TOTAL_CHARS = 200_000;
export const isDeviceEngine = (engine: string | null | undefined) => !!engine && engine.startsWith("device:");

// Control characters other than tab and newline are dropped (they never belong on a bill and can upset logs/exports).
// eslint-disable-next-line no-control-regex
const clean = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");

const page = z.object({
  pageNo: z.number().int().min(1).max(DEVICE_MAX_PAGES),
  engine: z.enum(DEVICE_ENGINES),
  text: z.string().max(MAX_PAGE_CHARS).transform(clean),
  confidence: z.number().min(0).max(1).nullable(),
  width: z.number().int().min(0).max(20_000),
  height: z.number().int().min(0).max(20_000),
});
export type DevicePage = z.input<typeof page>;

export const devicePagesSchema = z
  .array(page)
  .min(1)
  .max(DEVICE_MAX_PAGES)
  .refine((ps) => new Set(ps.map((p) => p.pageNo)).size === ps.length, "Each page number may appear once.")
  .refine((ps) => ps.reduce((n, p) => n + p.text.length, 0) <= MAX_TOTAL_CHARS, "Too much text.")
  .transform((ps) => [...ps].sort((a, b) => a.pageNo - b.pageNo));

/** Parses the JSON field sent with an upload. Anything missing or malformed → null (the server reads the bill instead). */
export function parseDevicePages(raw: unknown): z.output<typeof devicePagesSchema> | null {
  if (typeof raw !== "string" || !raw || raw.length > MAX_TOTAL_CHARS * 2) return null;
  try {
    const r = devicePagesSchema.safeParse(JSON.parse(raw));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}
