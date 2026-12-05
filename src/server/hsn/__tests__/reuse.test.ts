import { describe, expect, it } from "vitest";
import { normaliseDescription, rememberedCodes } from "../reuse";

describe("HSN reuse", () => {
  it("matches only the same product text", () => {
    expect(normaliseDescription("  Cotton-Yarn, 40s ")).toBe("cotton yarn 40s");
    expect(normaliseDescription("Cotton yarn 40s")).not.toBe(normaliseDescription("Cotton yarn 60s"));
  });
  it("keeps the latest human decision for each text", () => {
    const m = rememberedCodes([
      { description: "Cotton yarn 40s", codeId: "a", decidedAt: new Date("2026-01-01") },
      { description: "cotton  yarn 40S", codeId: "b", decidedAt: new Date("2026-03-01") },
      { description: "!!!", codeId: "c", decidedAt: new Date("2026-03-01") },
    ]);
    expect([...m]).toEqual([["cotton yarn 40s", "b"]]);
  });
});
