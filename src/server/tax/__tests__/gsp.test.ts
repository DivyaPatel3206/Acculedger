import { describe, expect, it } from "vitest";
import { gspProvider, mockGsp } from "../gsp";

describe("GSP adapter", () => {
  it("the mock saves a draft with a MOCK reference and has no way to file", async () => {
    const r = await mockGsp.saveDraft({ gstin: "24ABCFS4321K1Z5", period: "2026-11", returnType: "GSTR1", payload: { a: 1 } });
    expect(r).toMatchObject({ ok: true, isMock: true });
    expect(r.ok && r.reference.startsWith("MOCK-GSTR1-202611-K1Z5-")).toBe(true);
    expect("file" in mockGsp).toBe(false);
    expect(await mockGsp.saveDraft({ gstin: "bad", period: "2026-11", returnType: "GSTR3B", payload: null })).toEqual({ ok: false, error: "INVALID_GSTIN" });
  });
  it("is never available in production", () => {
    expect(gspProvider({ GSP_PROVIDER: "mock", NODE_ENV: "production" })).toBeNull();
    expect(gspProvider({ GSP_PROVIDER: "none", NODE_ENV: "development" })).toBeNull();
    expect(gspProvider({ GSP_PROVIDER: "mock", NODE_ENV: "development" })).toBe(mockGsp);
  });
});
