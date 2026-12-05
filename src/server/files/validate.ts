export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
export const ALLOWED = { "image/jpeg": "jpg", "image/png": "png", "application/pdf": "pdf" } as const;
export type AllowedMime = keyof typeof ALLOWED;
export class UploadError extends Error {
  constructor(public code: "EMPTY" | "TOO_LARGE" | "UNSUPPORTED_TYPE" | "TYPE_MISMATCH" | "RATE_LIMITED", message: string) {
    super(message);
    this.name = "UploadError";
  }
}
/** Content sniffing by magic bytes; the browser-declared MIME type is never trusted on its own. */
export function sniffMime(b: Uint8Array): AllowedMime | null {
  if (b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return "application/pdf";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  return null;
}
export function validateUpload(bytes: Uint8Array, declaredMime: string): AllowedMime {
  if (bytes.length === 0) throw new UploadError("EMPTY", "The file is empty.");
  if (bytes.length > MAX_UPLOAD_BYTES) throw new UploadError("TOO_LARGE", "The file is larger than 15 MB.");
  const sniffed = sniffMime(bytes);
  if (!sniffed) throw new UploadError("UNSUPPORTED_TYPE", "Only JPG, PNG and PDF files are supported.");
  if (declaredMime && declaredMime !== sniffed && !(declaredMime === "image/jpg" && sniffed === "image/jpeg"))
    throw new UploadError("TYPE_MISMATCH", "The file content does not match its declared type.");
  return sniffed;
}
/** Keep only a safe display name; storage keys never use it. */
export const safeFileName = (n: string) => n.replace(/[\\/\u0000-\u001f]/g, "_").replace(/^\.+/, "").slice(0, 120) || "upload";
