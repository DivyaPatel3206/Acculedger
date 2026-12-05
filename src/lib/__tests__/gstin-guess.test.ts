import { describe, expect, it } from "vitest";
import { guessFromGstin } from "../gstin-guess";
import { gstinCheckChar } from "../validation/india";

const make = (first14: string) => first14 + gstinCheckChar(first14);
describe("GSTIN fills the business", () => {
  it("state, PAN and a business-type guess", () => {
    const g = guessFromGstin(make("24ABCPS4321K1Z").toLowerCase());
    expect(g).toMatchObject({ valid: true, stateCode: "24", stateName: "Gujarat", pan: "ABCPS4321K", businessType: "PROPRIETORSHIP" });
    expect(guessFromGstin(make("27AAFFM1234Q1Z"))?.businessType).toBe("PARTNERSHIP");
    expect(guessFromGstin(make("29AABCT1234R1Z"))?.businessType).toBe("PRIVATE_LIMITED");
  });
  it("a wrong check character is flagged, not trusted", () => {
    const good = make("24ABCPS4321K1Z");
    const bad = good.slice(0, 14) + (good[14] === "A" ? "B" : "A");
    expect(guessFromGstin(bad)?.valid).toBe(false);
    expect(guessFromGstin("24ABC")).toBe(null);
  });
});
