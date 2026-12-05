import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { LocalDevStorage, objectKey, verifyLocalSignature } from "../storage";

const org = "11111111-1111-4111-8111-111111111111", doc = "22222222-2222-4222-8222-222222222222";
describe("local development storage + signed URLs", () => {
  const st = new LocalDevStorage(mkdtempSync(path.join(tmpdir(), "acl-")));
  const key = objectKey(org, doc);
  it("round-trips bytes and mints a short-lived signed URL", async () => {
    await st.put(key, Buffer.from("hello"));
    expect((await st.get(key)).toString()).toBe("hello");
    const u = new URL(await st.presignGet(key, 300), "http://x");
    expect(verifyLocalSignature(key, Number(u.searchParams.get("exp")), u.searchParams.get("sig")!)).toBe(true);
  });
  it("rejects expired, tampered and other-key signatures", async () => {
    const u = new URL(await st.presignGet(key, 300), "http://x"), exp = Number(u.searchParams.get("exp")), sig = u.searchParams.get("sig")!;
    expect(verifyLocalSignature(key, exp + 1, sig)).toBe(false);
    expect(verifyLocalSignature(objectKey(org, "33333333-3333-4333-8333-333333333333"), exp, sig)).toBe(false);
    const old = new URL(await st.presignGet(key, -5), "http://x");
    expect(verifyLocalSignature(key, Number(old.searchParams.get("exp")), old.searchParams.get("sig")!)).toBe(false);
  });
  it("refuses path-traversal keys", async () => {
    await expect(st.get("../../etc/passwd")).rejects.toThrow(/invalid storage key/);
  });
});
