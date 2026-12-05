import "server-only";
import { createHash } from "node:crypto";
import { withTenant, type Tx } from "@/server/db/tenant";
import { RuleError } from "@/server/db/pg-errors";
import { assertCan, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { recordPaymentTx } from "@/server/payments/payment.service";
import { parseStatement, suggestMatch, type OpenInvoice } from "./bank-statement";
import { booksOnly, reconcile, type BookPayment } from "./reconcile";
import { SYSTEM, SYSTEM_USER_ID } from "@/server/auth/system";

const MAX_BYTES = 2 * 1024 * 1024;
const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Import a bank statement CSV: parse, store each row, and suggest a matching open invoice for each.
 * The same file (by SHA-256) is imported only once per business. Nothing is recorded as paid here.
 */
export async function importStatement(actor: Actor, orgId: string, input: { fileName: string; text: string; accountLabel?: string | null; source?: "CSV" | "ACCOUNT_AGGREGATOR_MOCK" }) {
  assertCan(actor, "payments:write", { orgId });
  if (Buffer.byteLength(input.text, "utf8") > MAX_BYTES) throw new RuleError("The file is larger than 2 MB. Download one month at a time.", "22023");
  const parsed = parseStatement(input.text);
  if (!parsed.lines.length) throw new RuleError("No transactions were found in the file.", "22023");
  const sha256 = createHash("sha256").update(input.text).digest("hex");
  const r = await withTenant(ctxFor(actor, orgId), (tx) => insertLines(tx, actor, orgId, {
    fileName: input.fileName, sha256, accountLabel: input.accountLabel ?? null, source: input.source ?? "CSV", connectionId: null,
    lines: parsed.lines.map((l) => ({ ...l, externalId: null })),
  }));
  return { ...r, skipped: parsed.skipped };
}

export type NewLine = { lineNo?: number; txnDate: string; description: string; reference: string | null; amountPaise: number; balancePaise: number | null; externalId: string | null };
/**
 * Stores statement lines (CSV or a connected bank), skipping rows already received from the same connection, then
 * suggests open invoices for the rest and runs the automatic passbook check. Same transaction as the caller.
 */
export async function insertLines(tx: Tx, actor: Actor | typeof SYSTEM, orgId: string, input: { fileName: string; sha256: string; accountLabel: string | null; source: string; connectionId: string | null; lines: NewLine[] }) {
  const dup = await tx.bankStatementImport.findUnique({ where: { orgId_sha256: { orgId, sha256: input.sha256 } }, select: { id: true } });
  if (dup) return { importId: dup.id, duplicate: true, lines: 0, suggested: 0, reconciled: 0 };
  let lines = input.lines;
  if (input.connectionId) {
    const ids = lines.map((l) => l.externalId).filter((x): x is string => !!x);
    const have = new Set((await tx.bankStatementLine.findMany({ where: { orgId, connectionId: input.connectionId, externalId: { in: ids } }, select: { externalId: true } })).map((x) => x.externalId));
    lines = lines.filter((l) => !l.externalId || !have.has(l.externalId));
  }
  if (!lines.length) return { importId: null, duplicate: true, lines: 0, suggested: 0, reconciled: 0 };
  const open = await openInvoices(tx, orgId);
  const imp = await tx.bankStatementImport.create({
    data: { orgId, fileName: input.fileName.slice(0, 200), sha256: input.sha256, accountLabel: input.accountLabel?.slice(0, 80) || null, source: input.source, lineCount: lines.length, importedBy: actor.userId, connectionId: input.connectionId },
    select: { id: true },
  });
  let suggested = 0;
  await tx.bankStatementLine.createMany({
    data: lines.map((l, i) => {
      const sg = suggestMatch(l, open);
      if (sg) suggested++;
      return {
        orgId, importId: imp.id, lineNo: l.lineNo ?? i + 1, txnDate: new Date(`${l.txnDate}T00:00:00Z`), description: l.description, reference: l.reference,
        amountPaise: BigInt(l.amountPaise), balancePaise: l.balancePaise == null ? null : BigInt(l.balancePaise),
        status: sg ? "SUGGESTED" : "UNMATCHED", suggestedInvoiceId: sg?.invoiceId ?? null, matchScore: sg?.score ?? null, matchReason: sg?.reason ?? null,
        connectionId: input.connectionId, externalId: l.externalId,
      };
    }),
  });
  const reconciled = await autoReconcile(tx, orgId);
  // The audit log keeps counts and the file hash, not the narrations (they carry names and account details).
  await recordAudit(tx, { orgId, actor, action: "bank_statement.imported", entityType: "bank_statement_import", entityId: imp.id, after: { lines: lines.length, suggested, reconciled, sha256: input.sha256, source: input.source, connected: !!input.connectionId } });
  return { importId: imp.id, duplicate: false, lines: lines.length, suggested, reconciled };
}

/**
 * Automatic passbook check: links open bank lines to payments already recorded in the books (reconcile.ts). Only
 * links records; never creates or changes a payment. Lines a person unlinked are left alone.
 */
export async function autoReconcile(tx: Tx, orgId: string): Promise<number> {
  const lines = await tx.bankStatementLine.findMany({
    where: { orgId, status: { in: ["UNMATCHED", "SUGGESTED"] }, OR: [{ matchReason: null }, { matchReason: { not: UNLINKED } }] },
    orderBy: { txnDate: "asc" }, take: 2000, select: { id: true, txnDate: true, amountPaise: true, description: true, reference: true },
  });
  if (!lines.length) return 0;
  const from = new Date(lines[0].txnDate.getTime() - 15 * 86_400_000), to = new Date(lines[lines.length - 1].txnDate.getTime() + 3 * 86_400_000);
  const pays = await bookPayments(tx, orgId, from, to);
  const { pairs } = reconcile(lines.map((l) => ({ id: l.id, txnDate: day(l.txnDate), amountPaise: Number(l.amountPaise), description: l.description, reference: l.reference })), pays);
  let n = 0;
  for (const p of pairs) {
    const r = await tx.bankStatementLine.updateMany({ where: { id: p.lineId, orgId, status: { in: ["UNMATCHED", "SUGGESTED"] } }, data: { status: "RECONCILED", paymentId: p.paymentId, matchScore: 1, matchReason: p.reason, decidedBy: SYSTEM_USER_ID, decidedAt: new Date() } });
    n += r.count;
  }
  return n;
}
const UNLINKED = "Unlinked by a person";

/** Settled, non-reversed payments in the books (by settlement or receipt date) not yet linked to a bank line. */
async function bookPayments(tx: Tx, orgId: string, from: Date, to: Date): Promise<BookPayment[]> {
  const linked = new Set((await tx.bankStatementLine.findMany({ where: { orgId, status: { in: ["MATCHED", "RECONCILED"] }, paymentId: { not: null } }, select: { paymentId: true } })).map((x) => x.paymentId!));
  const rows = await tx.payment.findMany({
    where: { orgId, status: { in: ["CAPTURED", "MANUALLY_RECORDED"] }, method: { not: "CASH" }, OR: [{ settledAt: { gte: from, lte: to } }, { settledAt: null, receivedAt: { gte: from, lte: to } }] },
    select: { id: true, direction: true, amountPaise: true, method: true, reference: true, settledAt: true, receivedAt: true, invoice: { select: { number: true } } }, take: 5000,
  });
  return rows.filter((p) => !linked.has(p.id) && (p.settledAt ?? p.receivedAt)).map((p) => ({
    id: p.id, direction: p.direction === "OUT" ? "OUT" : "IN", amountPaise: Number(p.amountPaise), date: day((p.settledAt ?? p.receivedAt)!), method: p.method, reference: p.reference, invoiceNumber: p.invoice?.number ?? null,
  }));
}

/** Bank reconciliation summary for the page: what matched automatically, what is only in the bank, only in the books. */
export async function reconciliationSummary(actor: Actor, orgId: string) {
  assertCan(actor, "payments:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const since = new Date(Date.now() - 120 * 86_400_000);
    const lines = await tx.bankStatementLine.findMany({ where: { orgId, txnDate: { gte: since } }, select: { id: true, txnDate: true, amountPaise: true, status: true, description: true, matchReason: true, paymentId: true }, orderBy: { txnDate: "desc" }, take: 3000 });
    if (!lines.length) return null;
    const period = { from: day(lines[lines.length - 1].txnDate), to: day(lines[0].txnDate) };
    const pays = await bookPayments(tx, orgId, new Date(`${period.from}T00:00:00Z`), new Date(`${period.to}T00:00:00Z`));
    const missing = booksOnly(pays, new Set(), period);
    const sum = (xs: { amountPaise: bigint }[]) => xs.reduce((a, x) => a + Math.abs(Number(x.amountPaise)), 0);
    const auto = lines.filter((l) => l.status === "RECONCILED"), open = lines.filter((l) => l.status === "UNMATCHED" || l.status === "SUGGESTED");
    return {
      period,
      reconciled: { count: auto.length, paise: sum(auto), recent: auto.slice(0, 20).map((l) => ({ id: l.id, txnDate: day(l.txnDate), amountPaise: Number(l.amountPaise), description: l.description, reason: l.matchReason })) },
      matchedByPerson: lines.filter((l) => l.status === "MATCHED").length,
      bankOnly: { count: open.length, paise: sum(open) },
      booksOnly: { count: missing.length, paise: missing.reduce((a, p) => a + p.amountPaise, 0), items: missing.slice(0, 20) },
      ignored: lines.filter((l) => l.status === "IGNORED").length,
    };
  });
}

/** A person undoes an automatic link (wrong match). The line goes back to the queue and is not auto-linked again. */
export async function unlinkReconciled(actor: Actor, orgId: string, lineId: string) {
  assertCan(actor, "payments:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const l = await tx.bankStatementLine.findFirst({ where: { id: lineId, orgId }, select: { id: true, status: true, paymentId: true } });
    if (!l || l.status !== "RECONCILED") throw new RuleError("Only an automatic match can be undone here.", "23514");
    await tx.bankStatementLine.update({ where: { id: l.id }, data: { status: "UNMATCHED", paymentId: null, matchReason: UNLINKED, matchScore: null, decidedBy: null, decidedAt: null } });
    await recordAudit(tx, { orgId, actor, action: "bank_statement.unlinked", entityType: "bank_statement_line", entityId: l.id, before: { paymentId: l.paymentId } });
  });
}

async function openInvoices(tx: Tx, orgId: string): Promise<OpenInvoice[]> {
  const rows = await tx.invoice.findMany({
    where: { orgId, status: { in: ["ISSUED", "PARTIALLY_PAID"] } },
    select: { id: true, kind: true, number: true, buyerName: true, sellerName: true, issueDate: true, dueDate: true, totalPaise: true, paidPaise: true, creditedPaise: true },
    take: 5000,
  });
  return rows.map((r) => ({
    id: r.id, kind: r.kind as "SALES" | "PURCHASE", number: r.number, counterparty: r.kind === "SALES" ? r.buyerName : r.sellerName,
    invoiceDate: day(r.issueDate), dueDate: r.dueDate ? day(r.dueDate) : null, openPaise: Number(r.totalPaise - r.paidPaise - r.creditedPaise),
  }));
}

export async function listStatementLines(actor: Actor, orgId: string, opts: { status?: "OPEN" | "ALL" } = {}) {
  assertCan(actor, "payments:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const lines = await tx.bankStatementLine.findMany({
      where: { orgId, ...(opts.status === "ALL" ? {} : { status: { in: ["UNMATCHED", "SUGGESTED"] } }) },
      orderBy: [{ txnDate: "desc" }, { lineNo: "asc" }], take: 300,
    });
    const ids = [...new Set(lines.map((l) => l.suggestedInvoiceId).filter((x): x is string => !!x))];
    const invs = ids.length ? await tx.invoice.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, number: true, kind: true, buyerName: true, sellerName: true, totalPaise: true, paidPaise: true, creditedPaise: true } }) : [];
    const byId = new Map(invs.map((i) => [i.id, i]));
    const imports = await tx.bankStatementImport.findMany({ where: { orgId }, orderBy: { importedAt: "desc" }, take: 10, select: { id: true, fileName: true, accountLabel: true, lineCount: true, importedAt: true, source: true } });
    return {
      imports,
      lines: lines.map((l) => {
        const inv = l.suggestedInvoiceId ? byId.get(l.suggestedInvoiceId) : undefined;
        return {
          id: l.id, txnDate: day(l.txnDate), description: l.description, reference: l.reference, amountPaise: Number(l.amountPaise), status: l.status,
          matchScore: l.matchScore == null ? null : Number(l.matchScore), matchReason: l.matchReason,
          suggestion: inv ? { id: inv.id, number: inv.number, party: inv.kind === "SALES" ? inv.buyerName : inv.sellerName, openPaise: Number(inv.totalPaise - inv.paidPaise - inv.creditedPaise) } : null,
        };
      }),
    };
  });
}

/** Open invoices a person can pick for a line (money in → sales, money out → purchases), largest first. */
export async function candidatesFor(actor: Actor, orgId: string, lineId: string) {
  assertCan(actor, "payments:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const l = await tx.bankStatementLine.findFirst({ where: { id: lineId, orgId }, select: { amountPaise: true } });
    if (!l) return [];
    const kind = l.amountPaise > 0n ? "SALES" : "PURCHASE";
    return (await openInvoices(tx, orgId)).filter((o) => o.kind === kind && o.openPaise >= Math.abs(Number(l.amountPaise))).slice(0, 50);
  });
}

/**
 * A person accepts a match: the payment is recorded through the normal rules (balance, invoice status, journal,
 * audit) and the line is marked matched, in one transaction. The bank's reference (or the line number) becomes
 * the payment reference.
 */
export async function acceptMatch(actor: Actor, orgId: string, lineId: string, invoiceId?: string) {
  assertCan(actor, "payments:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    await tx.$queryRaw`SELECT id FROM bank_statement_lines WHERE id = ${lineId}::uuid AND "orgId" = ${orgId}::uuid FOR UPDATE`;
    const l = await tx.bankStatementLine.findFirst({ where: { id: lineId, orgId }, include: { import: { select: { fileName: true } } } });
    if (!l) throw new RuleError("Statement line not found.", "22023");
    if (l.status === "MATCHED") return { paymentId: l.paymentId!, idempotent: true };
    if (l.status === "IGNORED") throw new RuleError("This line was marked as not an invoice payment.", "23514");
    if (l.status === "RECONCILED") throw new RuleError("This line already matches a payment in your books.", "23514");
    const target = invoiceId ?? l.suggestedInvoiceId;
    if (!target) throw new RuleError("Pick the invoice this payment belongs to.", "22023");
    const ref = (l.reference && l.reference.length >= 4 ? l.reference : `BANK-${l.lineNo}-${l.importId.slice(0, 8)}`).slice(0, 100);
    const { paymentId } = await recordPaymentTx(tx, actor, orgId, { invoiceId: target, amountPaise: Math.abs(Number(l.amountPaise)), method: "BANK_TRANSFER", receivedOn: day(l.txnDate), reference: ref });
    await tx.bankStatementLine.update({ where: { id: l.id }, data: { status: "MATCHED", paymentId, suggestedInvoiceId: target, decidedBy: actor.userId, decidedAt: new Date() } });
    await recordAudit(tx, { orgId, actor, action: "bank_statement.matched", entityType: "payment", entityId: paymentId, after: { lineId: l.id, invoiceId: target, suggested: target === l.suggestedInvoiceId, score: l.matchScore == null ? null : Number(l.matchScore) } });
    return { paymentId, idempotent: false };
  });
}

export async function ignoreLine(actor: Actor, orgId: string, lineId: string) {
  assertCan(actor, "payments:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const l = await tx.bankStatementLine.findFirst({ where: { id: lineId, orgId }, select: { id: true, status: true } });
    if (!l) throw new RuleError("Statement line not found.", "22023");
    if (l.status === "IGNORED") return { idempotent: true };
    if (l.status === "MATCHED" || l.status === "RECONCILED") throw new RuleError("This line is already matched to a payment. Undo the match first.", "23514");
    await tx.bankStatementLine.update({ where: { id: l.id }, data: { status: "IGNORED", decidedBy: actor.userId, decidedAt: new Date() } });
    await recordAudit(tx, { orgId, actor, action: "bank_statement.ignored", entityType: "bank_statement_line", entityId: l.id });
    return { idempotent: false };
  });
}
