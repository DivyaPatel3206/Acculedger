import { describe, expect, it } from "vitest";
import { counterpartyFrom, decide, kindFor } from "../auto-confirm";
import type { Reviewed } from "@/server/extraction/reviewed";
import type { Issue } from "@/server/extraction/types";

const OWN = "24ABCFS4321K1Z5", OTHER = "24AAGFA2468P1Z1";
const bill = (o: Partial<Reviewed> = {}): Reviewed => ({
  sellerName: "Supplier", sellerGstin: OTHER, buyerName: "Me", buyerGstin: OWN, invoiceNumber: "TS/501", invoiceDate: "2026-11-02", dueDate: "2026-12-02",
  poReference: null, paymentTerms: null, items: [{ description: "Yarn", hsn: "5402", quantity: "10", unit: null, unitPricePaise: 10000, taxablePaise: 100000, taxRateBp: 500 }] as Reviewed["items"],
  taxableValuePaise: 100000, cgstPaise: 2500, sgstPaise: 2500, igstPaise: null, otherChargesPaise: null, totalPaise: 105000, ...o,
});
const on = { enabled: true, maxTotalPaise: 10_000_000n, minConfidence: 0.85 };
const base = { settings: on, ownGstin: OWN, orgType: "SUPPLIER" as const, reviewed: bill(), issues: [] as Issue[], confidence: 0.93, prior: { relationship: "INDUSTRY_TO_SUPPLIER" as const } };

describe("auto-confirm rules", () => {
  it("never confirms a bill read on the uploader's device", () => {
    const r = decide({ ...base, readOnDevice: true });
    expect(r.confirm).toBe(false);
    expect(r.reasons.join(" ")).toMatch(/read on the uploader's device/);
    expect(decide({ ...base, readOnDevice: false }).confirm).toBe(true);
  });
  it("confirms a clean bill from a known supplier within the limits, reusing the earlier relationship", () => {
    expect(decide(base)).toMatchObject({ confirm: true, kind: "PURCHASE", counterpartyType: "INDUSTRY" });
  });
  it("works for sales too", () => {
    const r = decide({ ...base, reviewed: bill({ sellerGstin: OWN, buyerGstin: OTHER }), prior: { relationship: "SUPPLIER_TO_RETAILER" } });
    expect(r).toMatchObject({ confirm: true, kind: "SALES", counterpartyType: "RETAILER" });
  });
  it("does nothing when switched off", () => {
    expect(decide({ ...base, settings: { ...on, enabled: false } })).toEqual({ confirm: false, kind: "PURCHASE", reasons: ["Auto-confirm is off for this business."] });
  });
  it("the first bill from a party always goes to a person", () => {
    const r = decide({ ...base, prior: null });
    expect(r.confirm).toBe(false);
    expect(r.reasons.join(" ")).toMatch(/First bill from this supplier/);
  });
  it("any error or warning keeps it in the queue", () => {
    const warn: Issue = { code: "POSSIBLE_DUPLICATE", severity: "warning", field: "invoiceNumber", message: "Another invoice has the same number." };
    const err: Issue = { code: "TAX_MISMATCH", severity: "error", field: "totalPaise", message: "Totals do not add up." };
    expect(decide({ ...base, issues: [warn] })).toMatchObject({ confirm: false });
    expect(decide({ ...base, issues: [err] }).reasons.join(" ")).toMatch(/Totals do not add up/);
  });
  it("low or unknown confidence, a total above the limit, unreadable total or no line items keep it in the queue", () => {
    expect(decide({ ...base, confidence: 0.6 }).reasons.join(" ")).toMatch(/60% is below the 85% minimum/);
    expect(decide({ ...base, confidence: null }).confirm).toBe(false);
    expect(decide({ ...base, settings: { ...on, maxTotalPaise: 100_000n } }).reasons.join(" ")).toMatch(/above your auto-confirm limit/);
    expect(decide({ ...base, reviewed: bill({ totalPaise: null }) }).confirm).toBe(false);
    expect(decide({ ...base, reviewed: bill({ items: [] }) }).reasons.join(" ")).toMatch(/No line items/);
  });
  it("never confirms a bill that does not name this business, or names it on both sides", () => {
    expect(kindFor(OWN, { sellerGstin: OTHER, buyerGstin: "27AAKFR1357Q1Z9" })).toBeNull();
    expect(kindFor(OWN, { sellerGstin: OWN, buyerGstin: OWN })).toBeNull();
    expect(kindFor(null, { sellerGstin: OWN, buyerGstin: OTHER })).toBeNull();
    expect(decide({ ...base, reviewed: bill({ buyerGstin: "27AAKFR1357Q1Z9" }) }).confirm).toBe(false);
  });
  it("does not reuse a relationship recorded from a different business type", () => {
    expect(counterpartyFrom("SUPPLIER_TO_RETAILER", "PURCHASE", "SUPPLIER")).toBeNull();
    expect(counterpartyFrom("RETAILER_TO_RETAILER", "PURCHASE", "RETAILER")).toBe("RETAILER");
    expect(decide({ ...base, prior: { relationship: "SUPPLIER_TO_RETAILER" } }).confirm).toBe(false);
  });
});
