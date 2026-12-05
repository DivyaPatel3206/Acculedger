import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** AES-256-GCM field encryption. Envelope: v1.<iv>.<tag>.<ciphertext> (base64url). */
export function encryptField(plain: string, keyB64: string): string {
  const key = Buffer.from(keyB64, "base64");
  if (key.length !== 32) throw new Error("Encryption key must be 32 bytes");
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [
    "v1",
    iv.toString("base64url"),
    c.getAuthTag().toString("base64url"),
    ct.toString("base64url"),
  ].join(".");
}
export function decryptField(envelope: string, keyB64: string): string {
  const [v, iv, tag, ct] = envelope.split(".");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("Unsupported ciphertext format");
  const d = createDecipheriv(
    "aes-256-gcm",
    Buffer.from(keyB64, "base64"),
    Buffer.from(iv, "base64url"),
  );
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
}
export const last4 = (s: string) => s.slice(-4);
export const maskTail = (tail: string) => `${"•".repeat(6)}${tail}`;
