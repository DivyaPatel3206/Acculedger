import { describe, expect, it } from "vitest";
import { billSnapshot, canonical, sha256, TOKEN_RE } from "../bill-snapshot";

const inv = { number: "SL/2026/118", issueDate: new Date("2026-11-20"), dueDate: new Date("2026-11-30"), placeOfSupplyState: "24", sellerName: "Divya Textiles", sellerGstin: "24ABCFS4321K1Z5", buyerName: "Asha Retail", buyerGstin: "24AAACB2230M1Z2",
  subtotalPaise: 10_500_000n, cgstPaise: 900_000n, sgstPaise: 900_000n, igstPaise: 0n, otherChargesPaise: 500_000n, totalPaise: 12_300_000n,
  items: [{ description: "Polyester yarn", hsnCode: "5402", quantity: { toString: () => "100.000" }, unit: "KGS", unitPricePaise: 95_000n, taxRateBp: 1800, taxablePaise: 9_500_000n, taxPaise: 1_710_000n, totalPaise: 11_210_000n }],
  // fields that must never reach a buyer's link:
  notes: "internal: chase Asha", pan: "ABCFS4321K", orgId: "o1", createdBy: "u1" } as never;

describe("bill snapshot for a buyer link", () => {
  it("holds what a tax invoice shows, and nothing internal", () => {
    const s = billSnapshot(inv, { legalName: "Divya Textiles LLP", tradeName: "Divya Textiles", stateCode: "24" });
    expect(s.seller).toEqual({ name: "Divya Textiles", gstin: "24ABCFS4321K1Z5", state: "24" });
    expect(s.totals).toMatchObject({ taxablePaise: "10000000", otherPaise: "500000", totalPaise: "12300000" });
    expect(s.items[0]).toMatchObject({ hsn: "5402", quantity: "100.000", ratePaise: "95000" });
    const json = JSON.stringify(s);
    for (const secret of ["internal", "ABCFS4321K\"", "orgId", "createdBy", "notes"]) expect(json.includes(secret)).toBe(false);
  });
  it("hashes the same bill the same way whatever the key order", () => {
    expect(sha256(canonical({ b: 1, a: [2, { d: 3, c: 4 }] }))).toBe(sha256(canonical({ a: [2, { c: 4, d: 3 }], b: 1 })));
    expect(TOKEN_RE.test("A".repeat(43))).toBe(true);
    expect(TOKEN_RE.test("A".repeat(42) + "!")).toBe(false);
  });
});
