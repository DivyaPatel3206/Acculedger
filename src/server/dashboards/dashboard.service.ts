import "server-only";
import { withTenant, type Tx } from "@/server/db/tenant";
import { assertCan, can, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { accountMovements, monthlyMovements } from "@/server/accounting/ledger.service";
import { CHART, type AccountKey } from "@/server/accounting/chart";
import { ageing, balances, byMonth, gstHeads, monthRange, profitAndLoss, topGroups, type AccountMovement } from "@/server/accounting/reports";
import { indicativeSetOff } from "@/server/tax/gst-engine";

/**
 * Dashboard queries. Every figure is computed from posted journals (accrual accounting) or from invoice rows, and its
 * label says which. Issued invoices are receivables/payables, never cash; "cash" figures come only from the Bank
 * account, which only recorded payments touch. Pending or disputed supplier invoices are shown separately and are
 * not in the buyer's books until accepted.
 */
export const WINDOW_MONTHS = 12;
const LIVE = ["ISSUED", "PARTIALLY_PAID", "PAID"] as const; // invoices that count (not draft/cancelled/void)
const OPEN = ["ISSUED", "PARTIALLY_PAID"] as const;

export function windowFor(asOf: Date, months = WINDOW_MONTHS) {
  const from = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() - (months - 1), 1));
  const to = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() + 1, 0));
  return { from, to, months: monthRange(asOf, months) };
}
type Monthly = { month: string; code: string; debitPaise: bigint; creditPaise: bigint };
/** Month series of an account's natural balance movement. */
function series(rows: Monthly[], months: string[], key: AccountKey, sign: "dr" | "cr") {
  const code = CHART[key].code;
  return byMonth(rows.filter((r) => r.code === code), months, (r) => new Date(`${r.month}-01T00:00:00Z`), (r) => (sign === "dr" ? r.debitPaise - r.creditPaise : r.creditPaise - r.debitPaise));
}
const sub = (a: bigint[], b: bigint[]) => a.map((v, i) => v - b[i]);
const add = (...xs: bigint[][]) => xs[0].map((_, i) => xs.reduce((s, x) => s + x[i], 0n));

async function sharedQueue(tx: Tx, orgId: string, side: "SELLER" | "BUYER") {
  const rows = await tx.sharedTransaction.findMany({
    where: { ...(side === "SELLER" ? { sellerOrgId: orgId } : { buyerOrgId: orgId }), status: { in: ["PENDING_BUYER", "DISPUTED"] } },
    orderBy: { createdAt: "desc" }, take: 50, select: { id: true, status: true, snapshot: true, createdAt: true },
  });
  return rows.map((r) => {
    const s = r.snapshot as { invoiceNumber: string; totalPaise: number; supplier: { name: string | null }; buyer: { name: string | null } };
    return { id: r.id, status: r.status, invoiceNumber: s.invoiceNumber, counterparty: side === "SELLER" ? s.buyer.name : s.supplier.name, totalPaise: BigInt(s.totalPaise), createdAt: r.createdAt };
  });
}
async function itemsByProduct(tx: Tx, orgId: string, kind: "SALES" | "PURCHASE", from: Date, to: Date) {
  const items = await tx.invoiceItem.findMany({
    where: { orgId, invoice: { kind, status: { in: [...LIVE] }, issueDate: { gte: from, lte: to } } },
    select: { productId: true, description: true, taxablePaise: true, product: { select: { name: true } } },
  });
  return topGroups(items.map((i) => ({ key: i.productId ?? i.description.trim().toLowerCase(), label: i.product?.name ?? i.description, value: i.taxablePaise })), 8);
}
async function invoicesByParty(tx: Tx, orgId: string, kind: "SALES" | "PURCHASE", from: Date, to: Date) {
  const inv = await tx.invoice.findMany({
    where: { orgId, kind, status: { in: [...LIVE] }, issueDate: { gte: from, lte: to } },
    select: { customerId: true, supplierId: true, buyerName: true, buyerGstin: true, sellerName: true, sellerGstin: true, subtotalPaise: true },
  });
  return topGroups(inv.map((i) => kind === "SALES"
    ? { key: i.customerId ?? i.buyerGstin ?? (i.buyerName ?? "unknown").toLowerCase(), label: i.buyerName ?? i.buyerGstin ?? "Unknown buyer", value: i.subtotalPaise }
    : { key: i.supplierId ?? (i.sellerGstin || (i.sellerName ?? "unknown").toLowerCase()), label: i.sellerName ?? i.sellerGstin ?? "Unknown supplier", value: i.subtotalPaise }), 8);
}
async function openItems(tx: Tx, orgId: string, kind: "SALES" | "PURCHASE") {
  return tx.invoice.findMany({ where: { orgId, kind, status: { in: [...OPEN] } }, select: { id: true, totalPaise: true, paidPaise: true, creditedPaise: true, issueDate: true, dueDate: true } });
}
async function recentPayments(tx: Tx, orgId: string, direction: "IN" | "OUT") {
  return tx.payment.findMany({
    where: { orgId, direction }, orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }], take: 15,
    select: { id: true, amountPaise: true, method: true, status: true, receivedAt: true, reversedAt: true, invoice: { select: { number: true, buyerName: true, sellerName: true } } },
  });
}

// ───────────── Seller ─────────────
export async function sellerDashboard(actor: Actor, orgId: string, asOf = new Date()) {
  assertCan(actor, "sales:read", { orgId });
  const may = (r: "gst" | "receivables" | "payments" | "purchases" | "payables") => can(actor, `${r}:read`, { orgId });
  const w = windowFor(asOf);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const [mv, all, monthly] = await Promise.all([accountMovements(tx, orgId, w.from, w.to), accountMovements(tx, orgId), monthlyMovements(tx, orgId, w.from, w.to)]);
    const b = balances(mv), bAll = balances(all), pl = profitAndLoss(b);
    const open = may("receivables") ? await openItems(tx, orgId, "SALES") : [];
    const age = ageing(open, asOf);
    const notShared = await tx.invoice.findMany({
      where: { orgId, kind: "SALES", status: { in: [...LIVE] }, sharedAsSeller: { is: null }, transactions: { some: { relationship: { not: "RETAILER_TO_CUSTOMER" } } } },
      orderBy: { issueDate: "desc" }, take: 20, select: { id: true, number: true, buyerName: true, buyerGstin: true, totalPaise: true },
    });
    return {
      window: w,
      sales: { grossPaise: pl.grossSalesPaise, creditNotesPaise: pl.salesCreditNotesPaise, netPaise: pl.netSalesPaise },
      outputGst: may("gst") ? gstHeads(b).output : null,
      receivables: may("receivables") ? { ledgerBalancePaise: bAll.AR, ...age, consistent: bAll.AR === age.outstandingPaise } : null,
      monthlyNetSales: sub(series(monthly, w.months, "SALES", "cr"), series(monthly, w.months, "SALES_RETURNS", "dr")),
      byProduct: await itemsByProduct(tx, orgId, "SALES", w.from, w.to),
      byCustomer: await invoicesByParty(tx, orgId, "SALES", w.from, w.to),
      payments: may("payments") ? await recentPayments(tx, orgId, "IN") : null,
      queue: await sharedQueue(tx, orgId, "SELLER"),
      notShared,
      purchases: may("purchases") ? { netPaise: pl.netPurchasesPaise, payablesLedgerPaise: may("payables") ? bAll.AP : null } : null,
    };
  });
}

// ───────────── Buyer ─────────────
export async function buyerDashboard(actor: Actor, orgId: string, asOf = new Date()) {
  assertCan(actor, "purchases:read", { orgId });
  const may = (r: "gst" | "payables" | "payments") => can(actor, `${r}:read`, { orgId });
  const w = windowFor(asOf);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const [mv, all, monthly] = await Promise.all([accountMovements(tx, orgId, w.from, w.to), accountMovements(tx, orgId), monthlyMovements(tx, orgId, w.from, w.to)]);
    const b = balances(mv), bAll = balances(all), pl = profitAndLoss(b);
    const open = may("payables") ? await openItems(tx, orgId, "PURCHASE") : [];
    const age = ageing(open, asOf);
    const queue = await sharedQueue(tx, orgId, "BUYER");
    return {
      window: w,
      purchases: { grossPaise: pl.grossPurchasesPaise, creditNotesPaise: pl.purchaseCreditNotesPaise, netPaise: pl.netPurchasesPaise },
      inputGst: may("gst") ? gstHeads(b).input : null,
      payables: may("payables") ? { ledgerBalancePaise: bAll.AP, ...age, consistent: bAll.AP === age.outstandingPaise } : null,
      monthlyNetPurchases: sub(series(monthly, w.months, "PURCHASES", "dr"), series(monthly, w.months, "PURCHASE_RETURNS", "cr")),
      bySupplier: await invoicesByParty(tx, orgId, "PURCHASE", w.from, w.to),
      byProduct: await itemsByProduct(tx, orgId, "PURCHASE", w.from, w.to),
      payments: may("payments") ? await recentPayments(tx, orgId, "OUT") : null,
      queue,
      pendingNotInBooksPaise: queue.reduce((a, q) => a + q.totalPaise, 0n),
    };
  });
}

// ───────────── Main accounts ─────────────
export async function mainDashboard(actor: Actor, orgId: string, asOf = new Date()) {
  assertCan(actor, "reports:read", { orgId });
  const w = windowFor(asOf);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const [mv, all, monthly] = await Promise.all([accountMovements(tx, orgId, w.from, w.to), accountMovements(tx, orgId), monthlyMovements(tx, orgId, w.from, w.to)]);
    const b = balances(mv), bAll = balances(all), pl = profitAndLoss(b), gst = gstHeads(b);
    const sumHeads = (h: { cgstPaise: bigint; sgstPaise: bigint; igstPaise: bigint }) => h.cgstPaise + h.sgstPaise + h.igstPaise;
    const outM = add(series(monthly, w.months, "OUTPUT_CGST", "cr"), series(monthly, w.months, "OUTPUT_SGST", "cr"), series(monthly, w.months, "OUTPUT_IGST", "cr"));
    const inM = add(series(monthly, w.months, "INPUT_CGST", "dr"), series(monthly, w.months, "INPUT_SGST", "dr"), series(monthly, w.months, "INPUT_IGST", "dr"));
    const bankCode = CHART.BANK.code;
    const cashIn = byMonth(monthly.filter((r) => r.code === bankCode), w.months, (r) => new Date(`${r.month}-01T00:00:00Z`), (r) => r.debitPaise);
    const cashOut = byMonth(monthly.filter((r) => r.code === bankCode), w.months, (r) => new Date(`${r.month}-01T00:00:00Z`), (r) => r.creditPaise);
    return {
      window: w,
      pl,
      gst: { output: gst.output, input: gst.input, outputTotalPaise: sumHeads(gst.output), inputTotalPaise: sumHeads(gst.input), setOff: indicativeSetOff(gst) },
      balances: { receivablesPaise: bAll.AR, payablesPaise: bAll.AP, bankPaise: bAll.BANK },
      cash: { inPaise: cashIn.reduce((a, v) => a + v, 0n), outPaise: cashOut.reduce((a, v) => a + v, 0n), monthlyIn: cashIn, monthlyOut: cashOut },
      monthly: {
        netSales: sub(series(monthly, w.months, "SALES", "cr"), series(monthly, w.months, "SALES_RETURNS", "dr")),
        netPurchases: sub(series(monthly, w.months, "PURCHASES", "dr"), series(monthly, w.months, "PURCHASE_RETURNS", "cr")),
        outputGst: outM, inputGst: inM,
      },
      empty: all.length === 0,
    };
  });
}

// ───────────── GST report ─────────────
export async function gstReport(actor: Actor, orgId: string, period: string) {
  assertCan(actor, "gst:read", { orgId });
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) throw new Error("period must be YYYY-MM");
  const [y, m] = period.split("-").map(Number);
  const from = new Date(Date.UTC(y, m - 1, 1)), to = new Date(Date.UTC(y, m, 0));
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const mv: AccountMovement[] = await accountMovements(tx, orgId, from, to);
    const b = balances(mv), g = gstHeads(b);
    const regSelect = { id: true, number: true, issueDate: true, status: true, buyerName: true, buyerGstin: true, sellerName: true, sellerGstin: true, supplyType: true, taxRuleVersion: true, taxReviewRequired: true, taxReviewNotes: true, subtotalPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, totalPaise: true, creditedPaise: true, source: true } as const;
    const [sales, purchases, creditJournals, pendingIn] = await Promise.all([
      tx.invoice.findMany({ where: { orgId, kind: "SALES", status: { not: "DRAFT" }, issueDate: { gte: from, lte: to } }, orderBy: [{ issueDate: "asc" }, { number: "asc" }], select: regSelect }),
      tx.invoice.findMany({ where: { orgId, kind: "PURCHASE", status: { not: "DRAFT" }, issueDate: { gte: from, lte: to } }, orderBy: [{ issueDate: "asc" }, { number: "asc" }], select: regSelect }),
      tx.journal.findMany({ where: { orgId, eventType: { in: ["CREDIT_NOTE_ISSUED", "CREDIT_NOTE_RECEIVED"] }, entryDate: { gte: from, lte: to } }, include: { entries: { include: { account: { select: { code: true } } } }, invoice: { select: { number: true } } }, orderBy: { entryDate: "asc" } }),
      tx.sharedTransaction.findMany({ where: { buyerOrgId: orgId, status: { in: ["PENDING_BUYER", "DISPUTED"] } }, select: { id: true, status: true, snapshot: true } }),
    ]);
    const heads = (lines: { account: { code: string }; debitPaise: bigint; creditPaise: bigint }[], codes: [string, string, string]) =>
      codes.map((c) => lines.filter((l) => l.account.code === c).reduce((a, l) => a + l.debitPaise + l.creditPaise, 0n)) as [bigint, bigint, bigint];
    return {
      period, from, to,
      outwardTaxablePaise: b.SALES - b.SALES_RETURNS,
      inwardTaxablePaise: b.PURCHASES - b.PURCHASE_RETURNS,
      output: g.output, input: g.input, setOff: indicativeSetOff(g),
      salesRegister: sales, purchaseRegister: purchases,
      creditNotes: creditJournals.map((j) => {
        const isOut = j.eventType === "CREDIT_NOTE_ISSUED";
        const [c, s, i] = heads(j.entries, isOut ? [CHART.OUTPUT_CGST.code, CHART.OUTPUT_SGST.code, CHART.OUTPUT_IGST.code] : [CHART.INPUT_CGST.code, CHART.INPUT_SGST.code, CHART.INPUT_IGST.code]);
        const taxable = j.entries.filter((e) => e.account.code === (isOut ? CHART.SALES_RETURNS.code : CHART.PURCHASE_RETURNS.code)).reduce((a, e) => a + e.debitPaise + e.creditPaise, 0n);
        return { id: j.id, direction: isOut ? "ISSUED" : "RECEIVED", entryDate: j.entryDate, invoiceNumber: j.invoice?.number ?? null, taxablePaise: taxable, cgstPaise: c, sgstPaise: s, igstPaise: i };
      }),
      needsReview: [...sales, ...purchases].filter((i) => i.taxReviewRequired).length,
      excludedPending: pendingIn.map((p) => { const s = p.snapshot as { invoiceNumber: string; supplier: { name: string | null }; taxPaise: number }; return { id: p.id, status: p.status, invoiceNumber: s.invoiceNumber, supplier: s.supplier.name, taxPaise: BigInt(s.taxPaise) }; }),
    };
  });
}

/**
 * "Needs attention" counts for the dashboard side panel. Each figure is included only when the actor may read it;
 * a hidden figure is null (the UI omits it), never zero.
 */
export async function attentionSummary(actor: Actor, orgId: string, today: string) {
  assertCan(actor, "reports:read", { orgId });
  const may = (a: Parameters<typeof can>[1]) => can(actor, a, { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const overdue = may("receivables:read")
      ? (await tx.$queryRaw<{ n: number; amt: bigint }[]>`
          SELECT count(*)::int AS n, COALESCE(sum("totalPaise" - "paidPaise" - "creditedPaise"), 0)::bigint AS amt FROM invoices
          WHERE "orgId" = ${orgId}::uuid AND kind = 'SALES' AND status::text IN ('ISSUED', 'PARTIALLY_PAID')
            AND "totalPaise" - "paidPaise" - "creditedPaise" > 0 AND "dueDate" < ${today}::date`)[0]
      : null;
    const disputes = may("disputes:read")
      ? await tx.sharedTransaction.count({ where: { status: "DISPUTED", OR: [{ sellerOrgId: orgId }, { buyerOrgId: orgId }] } })
      : null;
    const alerts = may("risk:read") ? await tx.riskAlert.count({ where: { orgId, status: { in: ["OPEN", "INVESTIGATING"] } } }) : null;
    const review = may("sales:read") ? await tx.invoice.count({ where: { orgId, taxReviewRequired: true, status: { notIn: ["CANCELLED", "VOID"] } } }) : null;
    return { overdue: overdue ? { count: overdue.n, amountPaise: overdue.amt } : null, disputes, alerts, review };
  });
}

/**
 * Home (design spec): the extra figures the redesigned Home needs. Each is included only when the actor may read it;
 * a hidden figure is null (the UI leaves it out), never zero.
 */
export async function homeSummary(actor: Actor, orgId: string, today: string) {
  assertCan(actor, "reports:read", { orgId });
  const may = (a: Parameters<typeof can>[1]) => can(actor, a, { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const weekAgo = new Date(`${today}T00:00:00Z`); weekAgo.setUTCDate(weekAgo.getUTCDate() - 6);
    const inWeek = may("payments:read")
      ? (await tx.$queryRaw<{ amt: bigint }[]>`
          SELECT COALESCE(sum("amountPaise"), 0)::bigint AS amt FROM payments
          WHERE "orgId" = ${orgId}::uuid AND direction = 'IN' AND status::text IN ('CAPTURED', 'MANUALLY_RECORDED')
            AND COALESCE("settledAt", "receivedAt") >= ${weekAgo}`)[0].amt
      : null;
    const toCheck = may("documents:read") ? await tx.ocrResult.count({ where: { orgId, state: { in: ["EXTRACTED", "IN_REVIEW"] } } }) : null;
    const bankToMatch = may("payments:read") ? await tx.bankStatementLine.count({ where: { orgId, status: { in: ["UNMATCHED", "SUGGESTED"] } } }) : null;
    const in7 = new Date(`${today}T00:00:00Z`); in7.setUTCDate(in7.getUTCDate() + 7);
    const payDueSoon = may("payables:read")
      ? (await tx.$queryRaw<{ n: number; amt: bigint }[]>`
          SELECT count(*)::int AS n, COALESCE(sum("totalPaise" - "paidPaise" - "creditedPaise"), 0)::bigint AS amt FROM invoices
          WHERE "orgId" = ${orgId}::uuid AND kind = 'PURCHASE' AND status::text IN ('ISSUED', 'PARTIALLY_PAID')
            AND "totalPaise" - "paidPaise" - "creditedPaise" > 0 AND "dueDate" >= ${today}::date AND "dueDate" <= ${in7}::date`)[0]
      : null;
    return { inWeekPaise: inWeek, toCheck, bankToMatch, payDueSoon: payDueSoon ? { count: payDueSoon.n, amountPaise: payDueSoon.amt } : null };
  });
}
