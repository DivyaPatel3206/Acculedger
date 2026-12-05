import "server-only";
import { withTenant } from "@/server/db/tenant";
import { assertCan, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { CHART } from "@/server/accounting/chart";
import { indicativeSetOff } from "./gst-engine";
import { buildGstr1, buildGstr3b, draftNotes, type DraftCreditNote, type DraftInvoice } from "./gst-return-draft";

const day = (d: Date) => d.toISOString().slice(0, 10);
const n = (b: bigint) => Number(b);

/** GSTR-1 and GSTR-3B drafts for one month (YYYY-MM), from confirmed invoices and credit notes. Read-only. */
export async function gstReturnDraft(actor: Actor, orgId: string, period: string) {
  assertCan(actor, "gst:read", { orgId });
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error("period must be YYYY-MM");
  const [y, m] = period.split("-").map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1)), to = new Date(Date.UTC(y, m, 0));
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const profile = await tx.businessProfile.findUnique({ where: { orgId }, select: { stateCode: true, gstin: true, legalName: true } });
    const sel = {
      id: true, number: true, issueDate: true, status: true, buyerName: true, buyerGstin: true, sellerGstin: true, placeOfSupplyState: true, supplyType: true,
      totalPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, taxReviewRequired: true,
      items: { orderBy: { lineNo: "asc" as const }, select: { hsnCode: true, description: true, unit: true, quantity: true, taxRateBp: true, taxablePaise: true, taxPaise: true } },
    } as const;
    const load = (kind: "SALES" | "PURCHASE") => tx.invoice.findMany({ where: { orgId, kind, status: { not: "DRAFT" }, issueDate: { gte: from, lte: to } }, orderBy: [{ issueDate: "asc" }, { number: "asc" }], select: sel });
    const [salesRows, purchaseRows, cnJournals] = await Promise.all([
      load("SALES"), load("PURCHASE"),
      tx.journal.findMany({ where: { orgId, eventType: { in: ["CREDIT_NOTE_ISSUED", "CREDIT_NOTE_RECEIVED"] }, entryDate: { gte: from, lte: to } }, include: { entries: { include: { account: { select: { code: true } } } }, invoice: { select: { number: true, buyerGstin: true, sellerGstin: true } } } }),
    ]);
    type Row = (typeof salesRows)[number];
    const toDraft = (r: Row): DraftInvoice => ({
      id: r.id, number: r.number, issueDate: day(r.issueDate), status: r.status, buyerName: r.buyerName, buyerGstin: r.buyerGstin, placeOfSupplyState: r.placeOfSupplyState,
      supplyType: r.supplyType, totalPaise: n(r.totalPaise), cgstPaise: n(r.cgstPaise), sgstPaise: n(r.sgstPaise), igstPaise: n(r.igstPaise), taxReviewRequired: r.taxReviewRequired,
      items: r.items.map((i) => ({ hsnCode: i.hsnCode, description: i.description, unit: i.unit, quantity: Number(i.quantity), taxRateBp: i.taxRateBp, taxablePaise: n(i.taxablePaise), taxPaise: n(i.taxPaise) })),
    });
    const sales = salesRows.map(toDraft), purchases = purchaseRows.map(toDraft);
    const sumCode = (j: (typeof cnJournals)[number], code: string) => n(j.entries.filter((e) => e.account.code === code).reduce((a, e) => a + e.debitPaise + e.creditPaise, 0n));
    const cn = (out: boolean): DraftCreditNote[] => cnJournals.filter((j) => (j.eventType === "CREDIT_NOTE_ISSUED") === out).map((j) => ({
      invoiceNumber: j.invoice?.number ?? null, counterpartyGstin: (out ? j.invoice?.buyerGstin : j.invoice?.sellerGstin) || null, entryDate: day(j.entryDate),
      taxablePaise: sumCode(j, out ? CHART.SALES_RETURNS.code : CHART.PURCHASE_RETURNS.code),
      cgstPaise: sumCode(j, out ? CHART.OUTPUT_CGST.code : CHART.INPUT_CGST.code), sgstPaise: sumCode(j, out ? CHART.OUTPUT_SGST.code : CHART.INPUT_SGST.code), igstPaise: sumCode(j, out ? CHART.OUTPUT_IGST.code : CHART.INPUT_IGST.code),
    }));
    const own = profile?.stateCode ?? null;
    const gstr1 = buildGstr1(sales, cn(true), own);
    const gstr3b = buildGstr3b(sales, purchases, cn(true), cn(false), own);
    const big = (t: { igstPaise: number; cgstPaise: number; sgstPaise: number }) => ({ igstPaise: BigInt(Math.max(0, t.igstPaise)), cgstPaise: BigInt(Math.max(0, t.cgstPaise)), sgstPaise: BigInt(Math.max(0, t.sgstPaise)) });
    const setOff = indicativeSetOff({ output: big(gstr3b.outward31a), input: big(gstr3b.itcEligible4a5) });
    const reviewCount = [...sales, ...purchases].filter((i) => i.taxReviewRequired).length;
    return {
      kind: "ACCULEDGER_GST_DRAFT", version: 1, status: "DRAFT_NOT_FILED", period, preparedAt: new Date().toISOString(),
      business: { gstin: profile?.gstin ?? null, legalName: profile?.legalName ?? null, stateCode: own },
      gstr1, gstr3b, setOff, notes: draftNotes({ gstr1, reviewCount, purchasesHeld: purchases.filter((p) => p.taxReviewRequired).length }),
    };
  });
}
