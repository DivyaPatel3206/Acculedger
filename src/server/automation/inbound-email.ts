/**
 * Bills by email (Day 9). Pure: provider authentication, payload parsing and attachment filtering.
 * Each provider forwards mail sent to bills+<token>@<INBOUND_EMAIL_DOMAIN> to /api/inbound-email/<provider>.
 *  • SendGrid Inbound Parse: multipart form (to, from, subject, attachment1..N). Authenticated with HTTP basic auth
 *    embedded in the webhook URL (SendGrid does not sign inbound parse posts).
 *  • Mailgun Routes (forward): multipart form (recipient, sender, subject, attachment-1..N) + timestamp/token/signature,
 *    HMAC-SHA256(signing key, timestamp + token). Posts older than 15 minutes or replayed tokens are refused.
 *  • Postmark Inbound: JSON (OriginalRecipient, ToFull, From, Subject, Attachments[].Content base64). Basic auth in the URL.
 *  • test: the local/dev mode, JSON shaped like Postmark's, guarded by the same basic-auth secret. Refused in production.
 * The mail body is treated as untrusted and is not stored or read: only the attachments are used.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export type Provider = "test" | "sendgrid" | "mailgun" | "postmark";
export type InboundAttachment = { name: string; mime: string; bytes: Buffer };
export type InboundMail = { recipients: string[]; from: string | null; subject: string | null; attachments: InboundAttachment[] };

export const ACCEPTED_MIME = new Set(["application/pdf", "image/jpeg", "image/png"]);
export const MAX_ATTACHMENTS = 5;

const safeEq = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Basic auth: any username, password = the shared secret. */
export function checkBasicAuth(header: string | null, secret: string | undefined): boolean {
  if (!secret || !header?.startsWith("Basic ")) return false;
  const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
  const i = decoded.indexOf(":");
  return i >= 0 && safeEq(decoded.slice(i + 1), secret);
}

export function checkMailgunSignature(f: { timestamp?: string | null; token?: string | null; signature?: string | null }, key: string | undefined, nowMs: number, maxAgeS = 900): boolean {
  if (!key || !f.timestamp || !f.token || !f.signature || !/^\d{9,11}$/.test(f.timestamp) || !/^[0-9a-f]{64}$/i.test(f.signature)) return false;
  if (Math.abs(nowMs / 1000 - Number(f.timestamp)) > maxAgeS) return false;
  const expected = createHmac("sha256", key).update(f.timestamp + f.token).digest("hex");
  return safeEq(expected, f.signature.toLowerCase());
}

/** All addresses in a To/recipient header ("A <x@y>, z@w"), lower-cased. */
export function addresses(v: string | null | undefined): string[] {
  if (!v) return [];
  return [...v.matchAll(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g)].map((m) => m[0].toLowerCase());
}

/** bills+<token>@<domain> → token, only for the configured domain. */
export function tokenFrom(address: string, domain: string): string | null {
  const m = /^bills\+([a-z0-9]{20,40})@(.+)$/.exec(address.toLowerCase());
  return m && m[2] === domain.toLowerCase() ? m[1] : null;
}

/** Sniff the real type; a declared type alone is not trusted (validateUpload re-checks in the pipeline). */
export function sniffMime(b: Buffer): string | null {
  if (b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  return null;
}

export type Kept = { kept: InboundAttachment[]; dropped: { name: string; reason: string }[] };
export function filterAttachments(list: InboundAttachment[], maxBytes: number): Kept {
  const kept: InboundAttachment[] = [], dropped: Kept["dropped"] = [];
  for (const a of list) {
    const mime = sniffMime(a.bytes);
    if (!mime || !ACCEPTED_MIME.has(mime)) dropped.push({ name: a.name, reason: "not a PDF, JPEG or PNG" });
    else if (a.bytes.length > maxBytes) dropped.push({ name: a.name, reason: "too large" });
    else if (kept.length >= MAX_ATTACHMENTS) dropped.push({ name: a.name, reason: `more than ${MAX_ATTACHMENTS} attachments` });
    else kept.push({ ...a, mime });
  }
  return { kept, dropped };
}

type FormLike = { get(name: string): unknown };
const str = (v: unknown) => (typeof v === "string" ? v : null);
type FileLike = { name: string; type: string; arrayBuffer(): Promise<ArrayBuffer> };
const isFile = (v: unknown): v is FileLike => !!v && typeof v === "object" && typeof (v as FileLike).arrayBuffer === "function";
async function files(form: FormLike, names: string[]): Promise<InboundAttachment[]> {
  const out: InboundAttachment[] = [];
  for (const n of names) {
    const f = form.get(n);
    if (isFile(f)) out.push({ name: f.name || n, mime: f.type, bytes: Buffer.from(await f.arrayBuffer()) });
  }
  return out;
}

export async function parseSendgrid(form: FormLike): Promise<InboundMail> {
  const n = Math.min(Number(str(form.get("attachments")) ?? 0) || 0, 20);
  // Envelope "to" is authoritative when present (Bcc/forwarded mail); fall back to the To header.
  let env: string[] = [];
  try { const e = JSON.parse(str(form.get("envelope")) ?? "{}") as { to?: string[] }; env = (e.to ?? []).flatMap(addresses); } catch { /* ignore */ }
  return { recipients: env.length ? env : addresses(str(form.get("to"))), from: addresses(str(form.get("from")))[0] ?? null, subject: str(form.get("subject")), attachments: await files(form, Array.from({ length: n }, (_, i) => `attachment${i + 1}`)) };
}

export async function parseMailgun(form: FormLike): Promise<InboundMail> {
  const n = Math.min(Number(str(form.get("attachment-count")) ?? 0) || 0, 20);
  return { recipients: addresses(str(form.get("recipient"))), from: addresses(str(form.get("sender")))[0] ?? null, subject: str(form.get("subject")), attachments: await files(form, Array.from({ length: n }, (_, i) => `attachment-${i + 1}`)) };
}

type PostmarkJson = { OriginalRecipient?: string; To?: string; ToFull?: { Email?: string }[]; From?: string; Subject?: string; Attachments?: { Name?: string; Content?: string; ContentType?: string }[] };
export function parsePostmark(j: PostmarkJson): InboundMail {
  const rcpt = [...addresses(j.OriginalRecipient), ...(j.ToFull ?? []).flatMap((t) => addresses(t.Email)), ...addresses(j.To)];
  return {
    recipients: [...new Set(rcpt)], from: addresses(j.From)[0] ?? null, subject: j.Subject ?? null,
    attachments: (j.Attachments ?? []).slice(0, 20).filter((a) => typeof a.Content === "string").map((a) => ({ name: a.Name ?? "attachment", mime: a.ContentType ?? "", bytes: Buffer.from(a.Content!, "base64") })),
  };
}
