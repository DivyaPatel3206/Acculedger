import { describe, expect, it } from "vitest";
import { hsnAccuracy } from "../eval";

describe("HSN suggestion accuracy", () => {
  it("scores exact, heading, chapter and candidate recall separately", () => {
    const a = hsnAccuracy([
      { suggested: "52081190", confirmed: "52081190", candidates: ["52081190", "52082190"], source: "ai" },
      { suggested: "52081290", confirmed: "52081190", candidates: ["52081290", "52081190"], source: "ai" }, // same heading, wrong code, right code shown
      { suggested: "54023300", confirmed: "52081190", candidates: ["54023300"], source: "rule" }, // wrong chapter, right code not shown
      { suggested: null, confirmed: "85395000", candidates: [], source: "rule" }, // nothing suggested: not counted in suggestion rates
    ]);
    expect(a.decisions).toBe(4);
    expect(a.exact).toEqual({ hits: 1, of: 3, rate: 0.333 });
    expect(a.heading).toEqual({ hits: 2, of: 3, rate: 0.667 });
    expect(a.chapter).toEqual({ hits: 2, of: 3, rate: 0.667 });
    expect(a.candidateRecall).toEqual({ hits: 2, of: 3, rate: 0.667 });
    expect(a.bySource.ai.exact).toEqual({ hits: 1, of: 2, rate: 0.5 });
    expect(a.bySource.rule.heading).toEqual({ hits: 0, of: 1, rate: 0 });
  });
  it("empty input has no rates", () => {
    expect(hsnAccuracy([]).exact.rate).toBeNull();
  });
});
