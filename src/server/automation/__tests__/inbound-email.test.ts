import { describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { addresses, checkBasicAuth, checkMailgunSignature, filterAttachments, parseMailgun, parsePostmark, parseSendgrid, sniffMime, tokenFrom } from "../inbound-email";

const PDF = Buffer.from("%PDF-1.4\n%test\n");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);
const TOKEN = "a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6";
class FakeFile { constructor(public name: string, public type: string, private b: Buffer) {} async arrayBuffer() { return this.b.buffer.slice(this.b.byteOffset, this.b.byteOffset + this.b.length); } }
const form = (o: Record<string, unknown>) => ({ get: (k: string) => o[k] ?? null });

describe("inbound email authentication", () => {
  it("basic auth compares only the password, in constant time", () => {
    const h = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString("base64")}`;
    const secret = "s".repeat(32);
    expect(checkBasicAuth(h("sendgrid", secret), secret)).toBe(true);
    expect(checkBasicAuth(h("x", "wrong"), secret)).toBe(false);
    expect(checkBasicAuth(null, secret)).toBe(false);
    expect(checkBasicAuth(h("x", secret), undefined)).toBe(false);
  });
  it("mailgun signatures must match and be fresh", () => {
    const key = "key-0123456789abcdef", ts = "1764720000", token = "abc123";
    const signature = createHmac("sha256", key).update(ts + token).digest("hex");
    const now = Number(ts) * 1000;
    expect(checkMailgunSignature({ timestamp: ts, token, signature }, key, now)).toBe(true);
    expect(checkMailgunSignature({ timestamp: ts, token, signature }, key, now + 20 * 60_000)).toBe(false);
    expect(checkMailgunSignature({ timestamp: ts, token: "other", signature }, key, now)).toBe(false);
    expect(checkMailgunSignature({ timestamp: ts, token, signature }, undefined, now)).toBe(false);
  });
});

describe("addresses and tokens", () => {
  it("reads every address and only accepts the configured domain", () => {
    expect(addresses(`"Bills" <bills+${TOKEN}@in.acculedger.test>, Other <o@x.com>`)).toEqual([`bills+${TOKEN}@in.acculedger.test`, "o@x.com"]);
    expect(tokenFrom(`bills+${TOKEN}@in.acculedger.test`, "in.acculedger.test")).toBe(TOKEN);
    expect(tokenFrom(`bills+${TOKEN}@evil.test`, "in.acculedger.test")).toBeNull();
    expect(tokenFrom("bills+short@in.acculedger.test", "in.acculedger.test")).toBeNull();
  });
});

describe("attachments", () => {
  it("keeps only real PDFs/images within the limits, by content not by name", () => {
    expect(sniffMime(PDF)).toBe("application/pdf");
    const r = filterAttachments([
      { name: "bill.pdf", mime: "application/pdf", bytes: PDF },
      { name: "evil.pdf", mime: "application/pdf", bytes: Buffer.from("MZ...") },
      { name: "big.png", mime: "image/png", bytes: Buffer.concat([PNG, Buffer.alloc(100)]) },
    ], 50);
    expect(r.kept.map((k) => k.name)).toEqual(["bill.pdf"]);
    expect(r.dropped).toEqual([{ name: "evil.pdf", reason: "not a PDF, JPEG or PNG" }, { name: "big.png", reason: "too large" }]);
    expect(filterAttachments(Array.from({ length: 7 }, (_, i) => ({ name: `${i}.pdf`, mime: "", bytes: PDF })), 1e6).kept).toHaveLength(5);
  });
});

describe("provider payloads", () => {
  it("SendGrid prefers the envelope recipients", async () => {
    const m = await parseSendgrid(form({ to: "x@y.com", envelope: JSON.stringify({ to: [`bills+${TOKEN}@in.acculedger.test`] }), from: "Supplier <a@supplier.in>", subject: "Invoice", attachments: "1", attachment1: new FakeFile("b.pdf", "application/pdf", PDF) }));
    expect(m).toMatchObject({ recipients: [`bills+${TOKEN}@in.acculedger.test`], from: "a@supplier.in", subject: "Invoice" });
    expect(m.attachments[0].bytes.equals(PDF)).toBe(true);
  });
  it("Mailgun forwards attachment-N files", async () => {
    const m = await parseMailgun(form({ recipient: `bills+${TOKEN}@in.acculedger.test`, sender: "a@s.in", "attachment-count": "1", "attachment-1": new FakeFile("x.png", "image/png", PNG) }));
    expect(m.attachments.map((a) => a.name)).toEqual(["x.png"]);
  });
  it("Postmark JSON with base64 attachments", () => {
    const m = parsePostmark({ OriginalRecipient: `bills+${TOKEN}@in.acculedger.test`, From: "a@s.in", Attachments: [{ Name: "b.pdf", ContentType: "application/pdf", Content: PDF.toString("base64") }] });
    expect(m.recipients).toEqual([`bills+${TOKEN}@in.acculedger.test`]);
    expect(m.attachments[0].bytes.equals(PDF)).toBe(true);
  });
});
