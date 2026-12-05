import { describe, expect, it } from "vitest";
import { extractInvoiceFields } from "../invoice-parser";
import { parseDate, parseMoneyToPaise } from "../parse-utils";
import { hasBlocking, toReviewed, validateInvoice, type Reviewed } from "../reviewed";
import { identityIssues, relationshipFor, RelationshipError } from "@/server/services/relationship";
import { sniffMime, validateUpload, UploadError } from "@/server/files/validate";

import { B, S, invText } from "@/server/__tests__/fixtures";
const parse = (t: string) => extractInvoiceFields([{ pageNo: 1, text: t }]);
const rv = (o = {}) => toReviewed(parse(invText(o)));
const codes = (r: Reviewed) => validateInvoice(r, new Date("2025-06-01")).map((i) => i.code);

describe("parsing helpers", () => {
  it("parses money without floats", () => {
    expect(parseMoneyToPaise("₹ 1,23,456.5")).toBe(12345650);
    expect(parseMoneyToPaise("0.07")).toBe(7);
    expect(parseMoneyToPaise("12.345")).toBeNull();
  });
  it("parses Indian day-first dates and rejects impossible ones", () => {
    expect(parseDate("12/05/2025")).toBe("2025-05-12");
    expect(parseDate("5 Jan 2025")).toBe("2025-01-05");
    expect(parseDate("31/02/2025")).toBeNull();
  });
});
describe("field extraction (from text, not pixels)", () => {
  it("reads the core fields with positions and confidences", () => {
    const f = parse(invText({ due: "11/06/2025", po: "PO-77" }));
    expect(f.sellerGstin.value).toBe(S); expect(f.buyerGstin.value).toBe(B);
    expect(f.sellerName.value).toBe("ACME TRADERS PVT LTD"); expect(f.buyerName.value).toBe("Beta Retail LLP");
    expect(f.invoiceNumber.value).toBe("INV-001"); expect(f.invoiceDate.value).toBe("2025-05-12"); expect(f.dueDate.value).toBe("2025-06-11");
    expect(f.poReference.value).toBe("PO-77"); expect(f.paymentTerms.value).toBe("Net 30");
    expect(f.totalPaise.value).toBe(590000); expect(f.cgstPaise.value).toBe(45000); expect(f.igstPaise.value).toBeNull();
    expect(f.items[0]).toMatchObject({ hsn: { value: "7214" }, quantity: { value: "10" }, unitPricePaise: { value: 50000 }, taxablePaise: { value: 500000 } });
    expect(f.invoiceNumber.confidence).toBeGreaterThan(0.8); expect(f.invoiceNumber.page).toBe(1);
  });
  it("does not invent missing values", () => {
    const f = extractInvoiceFields([{ pageNo: 1, text: "Some random text\nnothing useful here" }]);
    expect(f.invoiceNumber.value).toBeNull(); expect(f.totalPaise.value).toBeNull(); expect(f.items).toHaveLength(0);
    expect(f.sellerGstin.value).toBeNull();
  });
  it("ignores malformed GSTIN text instead of guessing", () => {
    expect(parse(invText({ bg: "24AAACB2230M1ZP1" })).buyerGstin.value).toBeNull();
  });
});
describe("deterministic validation", () => {
  it("accepts a consistent invoice (warnings only)", () => {
    const r = rv({ due: "11/06/2025" });
    expect(hasBlocking(validateInvoice(r, new Date("2025-06-01")))).toBe(false);
  });
  it("flags missing required fields", () => {
    const r = toReviewed(extractInvoiceFields([{ pageNo: 1, text: "hello world" }]));
    const c = codes(r);
    expect(c).toContain("MISSING_REQUIRED"); expect(c).toContain("NO_ITEMS");
  });
  it("flags total, subtotal and line mismatches", () => {
    expect(codes(rv({ total: "5901.00" }))).toContain("TOTAL_MISMATCH");
    expect(codes(rv({ taxable: "5200.00", total: "6100.00" }))).toContain("SUBTOTAL_MISMATCH");
    const r = rv(); r.items[0].unitPricePaise = 60000;
    expect(codes(r)).toContain("LINE_MISMATCH");
  });
  it("checks GSTIN format/checksum, same party, and dates", () => {
    expect(codes({ ...rv(), sellerGstin: "27AAAPL1234C1Z1" })).toContain("GSTIN_CHECKSUM");
    expect(codes({ ...rv(), buyerGstin: "BAD" })).toContain("GSTIN_FORMAT");
    expect(codes({ ...rv(), buyerGstin: S })).toContain("SAME_PARTY");
    expect(codes({ ...rv(), dueDate: "2025-05-01" })).toContain("DUE_BEFORE_INVOICE");
    expect(codes({ ...rv(), invoiceDate: "2030-01-01" })).toContain("DATE_FUTURE");
  });
  it("warns, but does not assert, about HSN and tax-type/state questions", () => {
    const r = rv(); r.items[0].hsn = null;
    const issues = validateInvoice(r, new Date("2025-06-01"));
    expect(issues.find((i) => i.code === "HSN_UNRESOLVED")?.severity).toBe("warning");
    expect(codes({ ...rv(), igstPaise: 1, cgstPaise: 0, sgstPaise: 0 })).not.toContain("TAX_TYPE_CONFLICT");
    expect(codes({ ...rv(), igstPaise: 100 })).toContain("TAX_TYPE_CONFLICT");
    expect(codes(rv())).toContain("TAX_TYPE_VS_STATE"); // intra-state tax types on a 27→24 inter-state pair
  });
});
describe("relationships and identity", () => {
  it("supports the four relationships on one model", () => {
    expect(relationshipFor("INDUSTRY", "SALES", "SUPPLIER")).toBe("INDUSTRY_TO_SUPPLIER");
    expect(relationshipFor("SUPPLIER", "SALES", "RETAILER")).toBe("SUPPLIER_TO_RETAILER");
    expect(relationshipFor("RETAILER", "SALES", "CUSTOMER")).toBe("RETAILER_TO_CUSTOMER");
    expect(relationshipFor("RETAILER", "SALES", "RETAILER")).toBe("RETAILER_TO_RETAILER");
    expect(relationshipFor("RETAILER", "PURCHASE", "SUPPLIER")).toBe("SUPPLIER_TO_RETAILER");
    expect(relationshipFor("RETAILER", "PURCHASE", "RETAILER")).toBe("RETAILER_TO_RETAILER");
  });
  it("rejects unsupported pairs", () => {
    expect(() => relationshipFor("SUPPLIER", "SALES", "CUSTOMER")).toThrow(RelationshipError);
    expect(() => relationshipFor("RETAILER", "SALES", "INDUSTRY")).toThrow(RelationshipError);
  });
  it("requires the document to name my business", () => {
    expect(identityIssues("SALES", S, { sellerGstin: S, buyerGstin: B })).toEqual([]);
    expect(identityIssues("SALES", S, { sellerGstin: B, buyerGstin: S })[0].code).toBe("NOT_MY_BUSINESS");
    expect(identityIssues("PURCHASE", B, { sellerGstin: S, buyerGstin: null })[0].severity).toBe("warning");
  });
});
describe("upload validation", () => {
  const png = Buffer.from("89504e470d0a1a0a0000", "hex"), pdf = Buffer.from("%PDF-1.7 x"), exe = Buffer.from("MZ\x90\x00");
  it("sniffs content rather than trusting the declared type", () => {
    expect(sniffMime(png)).toBe("image/png"); expect(sniffMime(pdf)).toBe("application/pdf"); expect(sniffMime(exe)).toBeNull();
    expect(validateUpload(png, "image/png")).toBe("image/png");
  });
  it("rejects empty, oversized, unsupported and mislabeled files", () => {
    expect(() => validateUpload(Buffer.alloc(0), "image/png")).toThrow(UploadError);
    expect(() => validateUpload(Buffer.alloc(16 * 1024 * 1024, 0x25), "application/pdf")).toThrow(/15 MB/);
    expect(() => validateUpload(exe, "application/pdf")).toThrow(/Only JPG/);
    expect(() => validateUpload(png, "application/pdf")).toThrow(/does not match/);
  });
});
