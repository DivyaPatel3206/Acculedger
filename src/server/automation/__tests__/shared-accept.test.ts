import { describe, expect, it } from "vitest";
import { decideSharedAccept } from "../shared-accept";

const rule = { enabled: true, maxTotalPaise: 5_000_000n, minHistory: 3 };
const clean = { accepted: 5, disputedRecently: 0, disputedOpen: 0 };
describe("shared invoice auto-accept", () => {
  it("accepts from a supplier with enough clean history within the limit", () => {
    expect(decideSharedAccept(rule, clean, 4_000_000n).accept).toBe(true);
  });
  it("waits for a person otherwise", () => {
    expect(decideSharedAccept({ ...rule, enabled: false }, clean, 1n).accept).toBe(false);
    expect(decideSharedAccept(rule, { ...clean, accepted: 2 }, 1n).reasons[0]).toMatch(/needs 3/);
    expect(decideSharedAccept(rule, { ...clean, disputedOpen: 1 }, 1n).reasons[0]).toMatch(/disputed right now/);
    expect(decideSharedAccept(rule, { ...clean, disputedRecently: 1 }, 1n).reasons[0]).toMatch(/last 180 days/);
    expect(decideSharedAccept(rule, clean, 5_000_001n).reasons[0]).toMatch(/above your auto-accept limit/);
  });
});
