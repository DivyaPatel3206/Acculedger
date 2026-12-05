import { describe, expect, it } from "vitest";
import { CUSTOMERS, ME, MEHTA, SUPPLIERS, addDays, gst, invoiceText, makeInvoice, reseed, today } from "../demo-invoices";
import { extractInvoiceFields } from "@/server/extraction/invoice-parser";
import { toReviewed, validateInvoice } from "@/server/extraction/reviewed";
import { identityIssues, relationshipFor } from "@/server/services/relationship";
import { createOrganizationSchema } from "@/lib/validation/schemas";
import { gstinChecksumOk } from "@/lib/validation/india";

const me = { name: ME.legalName, gstin: gst(ME.state, ME.pan) };
const profile = (b: typeof ME) => ({ legalName: b.legalName, businessType: "PARTNERSHIP", gstin: gst(b.state, b.pan), pan: b.pan, addressLine1: b.address, city: b.city, stateCode: b.state, pincode: b.pincode, contactEmail: "demo@acculedger.test", contactPhone: "9876543210" });

describe("demo seed data", () => {
  it("business profiles pass the real onboarding schema and GSTINs have valid check digits", () => {
    expect(() => createOrganizationSchema.parse(profile(ME))).not.toThrow();
    expect(() => createOrganizationSchema.parse(profile(MEHTA))).not.toThrow();
    for (const p of [...CUSTOMERS, ...SUPPLIERS]) expect(gstinChecksumOk(p.gstin)).toBe(true);
    expect(CUSTOMERS[0].gstin).toBe(gst(MEHTA.state, MEHTA.pan)); // so sharing links to the buyer business
    expect(relationshipFor("SUPPLIER", "SALES", "RETAILER")).toBe("SUPPLIER_TO_RETAILER");
    expect(relationshipFor("SUPPLIER", "PURCHASE", "INDUSTRY")).toBe("INDUSTRY_TO_SUPPLIER");
  });

  it("every generated sale and purchase is read exactly by the parser and passes confirm-time checks", () => {
    reseed();
    const problems: string[] = [];
    let n = 0;
    for (let i = 0; i < 80; i++) {
      const sale = i % 2 === 0;
      const party = sale ? CUSTOMERS[i % CUSTOMERS.length] : SUPPLIERS[i % SUPPLIERS.length];
      const inv = makeInvoice(`SGT/26-27/${1000 + i}`, addDays(today, -340 + i * 4), sale ? me : party, sale ? party : me, 1 + (i % 3), 0.8 + (i % 5) * 0.3);
      const r = toReviewed(extractInvoiceFields([{ pageNo: 1, text: invoiceText(inv) }]));
      const errors = [...validateInvoice(r), ...identityIssues(sale ? "SALES" : "PURCHASE", me.gstin, r)].filter((x) => x.severity === "error");
      if (errors.length) problems.push(`${inv.no}: ${errors.map((e) => e.code).join(",")}`);
      const want = { invoiceNumber: inv.no, sellerGstin: inv.seller.gstin, buyerGstin: inv.buyer.gstin, totalPaise: inv.total, taxableValuePaise: inv.taxable, items: inv.lines.length };
      const got = { invoiceNumber: r.invoiceNumber, sellerGstin: r.sellerGstin, buyerGstin: r.buyerGstin, totalPaise: r.totalPaise, taxableValuePaise: r.taxableValuePaise, items: r.items.length };
      if (JSON.stringify(want) !== JSON.stringify(got)) problems.push(`${inv.no}: parsed ${JSON.stringify(got)} expected ${JSON.stringify(want)}`);
      if (inv.taxable + inv.cgst + inv.sgst + inv.igst !== inv.total) problems.push(`${inv.no}: totals do not add up`);
      n++;
    }
    expect(problems).toEqual([]);
    expect(n).toBe(80);
  });

  it("intra-state invoices carry CGST+SGST, inter-state IGST", () => {
    reseed();
    const intra = makeInvoice("A", today, me, CUSTOMERS[1], 2), inter = makeInvoice("B", today, me, CUSTOMERS[2], 2);
    expect(intra.igst).toBe(0);
    expect(intra.cgst).toBe(intra.sgst);
    expect(inter.cgst + inter.sgst).toBe(0);
    expect(inter.igst).toBeGreaterThan(0);
  });
});
