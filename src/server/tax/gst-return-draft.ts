/**
 * GST return drafts (Day 9). Pure: groups a month's confirmed invoices into the tables of GSTR-1 and the headline
 * figures of GSTR-3B, so the person filing has the numbers ready. A DRAFT for review, not a filing and not the
 * GSTN offline-tool JSON: AccuLedger never submits a return (a person files, through the GST portal or a GSP,
 * with their own OTP/EVC). Things the draft cannot know (exports, nil-rated/exempt splits, RCM, ITC reversals,
 * amendments) are listed in `notes` for the person to add.
 */

/** Inter-state B2C invoices above this value are reported invoice-wise (B2CL). ₹1,00,000 from 1 Aug 2024; check before use. */
export const B2CL_THRESHOLD_PAISE = 10_000_000;

export type DraftItem = { hsnCode: string | null; description: string; unit: string | null; quantity: number; taxRateBp: number; taxablePaise: number; taxPaise: number };
export type DraftInvoice = {
  id: string; number: string; issueDate: string; status: string; buyerName: string | null; buyerGstin: string | null; placeOfSupplyState: string | null;
  supplyType: string | null; totalPaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number; taxReviewRequired: boolean; items: DraftItem[];
};
export type DraftCreditNote = { invoiceNumber: string | null; counterpartyGstin: string | null; entryDate: string; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number };
export type Tax = { taxablePaise: number; igstPaise: number; cgstPaise: number; sgstPaise: number };

const z = (): Tax => ({ taxablePaise: 0, igstPaise: 0, cgstPaise: 0, sgstPaise: 0 });
const add = (a: Tax, b: Tax) => { a.taxablePaise += b.taxablePaise; a.igstPaise += b.igstPaise; a.cgstPaise += b.cgstPaise; a.sgstPaise += b.sgstPaise; return a; };
const GSTIN = /^\d{2}[A-Z0-9]{13}$/;

/** Split an item's tax the way its invoice was taxed (IGST, or CGST+SGST halves; the odd paisa goes to CGST). */
export function itemTax(inv: Pick<DraftInvoice, "igstPaise">, it: Pick<DraftItem, "taxablePaise" | "taxPaise">): Tax {
  if (inv.igstPaise > 0) return { taxablePaise: it.taxablePaise, igstPaise: it.taxPaise, cgstPaise: 0, sgstPaise: 0 };
  const s = Math.floor(it.taxPaise / 2);
  return { taxablePaise: it.taxablePaise, igstPaise: 0, cgstPaise: it.taxPaise - s, sgstPaise: s };
}

export function placeOfSupply(inv: Pick<DraftInvoice, "placeOfSupplyState" | "buyerGstin">, ownState: string | null): string | null {
  if (inv.placeOfSupplyState && /^\d{2}$/.test(inv.placeOfSupplyState)) return inv.placeOfSupplyState;
  if (inv.buyerGstin && GSTIN.test(inv.buyerGstin)) return inv.buyerGstin.slice(0, 2);
  return ownState;
}

export type Gstr1Draft = {
  b2b: { gstin: string; name: string | null; invoices: { number: string; date: string; valuePaise: number; pos: string | null; rates: (Tax & { rateBp: number })[] }[] }[];
  b2cl: { number: string; date: string; valuePaise: number; pos: string | null; rates: (Tax & { rateBp: number })[] }[];
  b2cs: (Tax & { pos: string | null; rateBp: number; type: "INTRA" | "INTER" })[];
  hsn: (Tax & { hsn: string; description: string; unit: string | null; quantity: number; rateBp: number })[];
  creditNotes: { registered: DraftCreditNote[]; unregistered: DraftCreditNote[] };
  documents: { from: string | null; to: string | null; total: number; cancelled: number };
  totals: Tax & { invoiceCount: number };
};

function byRate(inv: DraftInvoice) {
  const m = new Map<number, Tax>();
  for (const it of inv.items) add(m.get(it.taxRateBp) ?? m.set(it.taxRateBp, z()).get(it.taxRateBp)!, itemTax(inv, it));
  return [...m].sort((a, b) => a[0] - b[0]).map(([rateBp, t]) => ({ rateBp, ...t }));
}

export function buildGstr1(invoices: readonly DraftInvoice[], creditNotes: readonly DraftCreditNote[], ownState: string | null): Gstr1Draft {
  const live = invoices.filter((i) => i.status !== "CANCELLED" && i.status !== "DRAFT");
  const b2b = new Map<string, Gstr1Draft["b2b"][number]>(), b2cl: Gstr1Draft["b2cl"] = [], b2cs = new Map<string, Gstr1Draft["b2cs"][number]>(), hsn = new Map<string, Gstr1Draft["hsn"][number]>();
  const totals = { ...z(), invoiceCount: live.length };
  for (const inv of live) {
    const pos = placeOfSupply(inv, ownState), rates = byRate(inv), inter = inv.igstPaise > 0;
    for (const r of rates) add(totals, r);
    if (inv.buyerGstin && GSTIN.test(inv.buyerGstin)) {
      const g = b2b.get(inv.buyerGstin) ?? b2b.set(inv.buyerGstin, { gstin: inv.buyerGstin, name: inv.buyerName, invoices: [] }).get(inv.buyerGstin)!;
      g.invoices.push({ number: inv.number, date: inv.issueDate, valuePaise: inv.totalPaise, pos, rates });
    } else if (inter && inv.totalPaise > B2CL_THRESHOLD_PAISE) {
      b2cl.push({ number: inv.number, date: inv.issueDate, valuePaise: inv.totalPaise, pos, rates });
    } else {
      for (const r of rates) {
        const k = `${pos}|${r.rateBp}|${inter}`;
        const row = b2cs.get(k) ?? b2cs.set(k, { ...z(), pos, rateBp: r.rateBp, type: inter ? "INTER" : "INTRA" }).get(k)!;
        add(row, r);
      }
    }
    for (const it of inv.items) {
      const code = (it.hsnCode ?? "").replace(/\D/g, "") || "MISSING";
      const k = `${code}|${it.taxRateBp}|${it.unit ?? ""}`;
      const row = hsn.get(k) ?? hsn.set(k, { ...z(), hsn: code, description: it.description.slice(0, 30), unit: it.unit, quantity: 0, rateBp: it.taxRateBp }).get(k)!;
      add(row, itemTax(inv, it)); row.quantity = Math.round((row.quantity + it.quantity) * 1000) / 1000;
    }
  }
  const nums = invoices.map((i) => i.number).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
  return {
    b2b: [...b2b.values()].sort((a, b) => a.gstin.localeCompare(b.gstin)), b2cl, b2cs: [...b2cs.values()], hsn: [...hsn.values()].sort((a, b) => a.hsn.localeCompare(b.hsn)),
    creditNotes: { registered: creditNotes.filter((c) => c.counterpartyGstin && GSTIN.test(c.counterpartyGstin)), unregistered: creditNotes.filter((c) => !c.counterpartyGstin || !GSTIN.test(c.counterpartyGstin)) },
    documents: { from: nums[0] ?? null, to: nums.at(-1) ?? null, total: invoices.length, cancelled: invoices.filter((i) => i.status === "CANCELLED").length },
    totals,
  };
}

export type Gstr3bDraft = {
  outward31a: Tax;            // 3.1(a) outward taxable supplies (other than zero-rated, nil, exempted), net of credit notes issued
  itcEligible4a5: Tax;        // 4(A)(5) all other ITC, from confirmed purchase bills, net of credit notes received
  interStateUnregistered32: { pos: string | null; taxablePaise: number; igstPaise: number }[]; // 3.2 inter-state supplies to unregistered persons
};

export function buildGstr3b(sales: readonly DraftInvoice[], purchases: readonly DraftInvoice[], cnIssued: readonly DraftCreditNote[], cnReceived: readonly DraftCreditNote[], ownState: string | null): Gstr3bDraft {
  const sum = (invs: readonly DraftInvoice[]) => invs.filter((i) => i.status !== "CANCELLED" && i.status !== "DRAFT").reduce((a, i) => { for (const it of i.items) add(a, itemTax(i, it)); return a; }, z());
  const less = (a: Tax, cns: readonly DraftCreditNote[]) => { for (const c of cns) { a.taxablePaise -= c.taxablePaise; a.igstPaise -= c.igstPaise; a.cgstPaise -= c.cgstPaise; a.sgstPaise -= c.sgstPaise; } return a; };
  const out = less(sum(sales), cnIssued), itc = less(sum(purchases.filter((p) => !p.taxReviewRequired)), cnReceived);
  const unreg = new Map<string, { pos: string | null; taxablePaise: number; igstPaise: number }>();
  for (const i of sales) {
    if (i.status === "CANCELLED" || i.status === "DRAFT" || i.igstPaise <= 0 || (i.buyerGstin && GSTIN.test(i.buyerGstin))) continue;
    const pos = placeOfSupply(i, ownState), k = String(pos);
    const row = unreg.get(k) ?? unreg.set(k, { pos, taxablePaise: 0, igstPaise: 0 }).get(k)!;
    for (const it of i.items) { const t = itemTax(i, it); row.taxablePaise += t.taxablePaise; row.igstPaise += t.igstPaise; }
  }
  return {
    outward31a: out, itcEligible4a5: itc, interStateUnregistered32: [...unreg.values()],
  };
}

export function draftNotes(d: { gstr1: Gstr1Draft; reviewCount: number; purchasesHeld: number }): string[] {
  const n = ["Draft for review. AccuLedger does not file returns; a person files on the GST portal (or through a GSP) with their own OTP/EVC.",
    "Not included: exports and SEZ supplies, nil-rated/exempt/non-GST splits, reverse charge, ITC reversals (Rule 42/43, Section 17(5)), amendments of earlier periods, and IMS/GSTR-2B reconciliation. Add these yourself.",
    "The payable figures are indicative: they apply the set-off order but not your cash/credit ledger balances, interest or late fees."];
  if (d.gstr1.hsn.some((h) => h.hsn === "MISSING")) n.push("Some items have no HSN code: fix them on the Products page before filing.");
  if (d.reviewCount) n.push(`${d.reviewCount} invoice(s) are flagged for a GST check; review them first.`);
  if (d.purchasesHeld) n.push(`${d.purchasesHeld} purchase bill(s) flagged for a GST check are left out of the input tax credit until reviewed.`);
  return n;
}
