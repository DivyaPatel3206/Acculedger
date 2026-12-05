/**
 * Event -> journal mapping. Pure. Every business event that changes the books maps to exactly ONE journal whose
 * idempotency key is (orgId, eventType, sourceId) — enforced by a UNIQUE constraint in the database — so retries,
 * double clicks and concurrent requests cannot count the same event twice.
 *
 * | Event                     | Source id            | Who posts | Lines                                                       |
 * |---------------------------|----------------------|-----------|-------------------------------------------------------------|
 * | SALES_INVOICE_ISSUED      | sales invoice id     | seller    | Dr AR total / Cr Sales subtotal, Cr Output CGST/SGST/IGST   |
 * | PURCHASE_INVOICE_RECORDED | purchase invoice id  | buyer     | Dr Purchases subtotal, Dr Input GST / Cr AP total           |
 * | PAYMENT_RECEIVED          | payment id           | seller    | Dr Bank / Cr AR (+ Cr Customer advances for any excess)     |
 * | PAYMENT_MADE              | payment id           | buyer     | Dr AP (+ Dr Supplier advances for any excess) / Cr Bank     |
 * | CREDIT_NOTE_ISSUED        | discrepancy event id | seller    | Dr Sales credit notes, Dr Output GST / Cr AR                |
 * | CREDIT_NOTE_RECEIVED      | discrepancy event id | buyer     | Dr AP / Cr Purchase credit notes, Cr Input GST              |
 * | REVERSAL                  | reversed journal id  | either    | mirror of the reversed journal (Dr<->Cr)                    |
 *
 * Issuing an invoice is NOT cash: it moves AR, never Bank. Only a recorded payment touches Bank.
 * A buyer posts a supplier's invoice only after accepting it; a pending or disputed invoice has no ledger effect.
 * Each organization posts only its own side, in its own context. There are no cross-organization postings.
 */
import { CHART, type AccountKey } from "./chart";

export type JournalEvent = "SALES_INVOICE_ISSUED" | "PURCHASE_INVOICE_RECORDED" | "PAYMENT_RECEIVED" | "PAYMENT_MADE" | "CREDIT_NOTE_ISSUED" | "CREDIT_NOTE_RECEIVED" | "REVERSAL";
export type Line = { account: AccountKey; debitPaise: bigint; creditPaise: bigint; memo?: string };
export type InvoiceAmounts = { subtotalPaise: bigint; cgstPaise: bigint; sgstPaise: bigint; igstPaise: bigint; totalPaise: bigint };
export type CreditAmounts = { taxablePaise: bigint; cgstPaise: bigint; sgstPaise: bigint; igstPaise: bigint };
export const RULES_VERSION = "posting-rules-v1";

export class UnbalancedJournalError extends Error {}
const dr = (account: AccountKey, v: bigint): Line[] => (v > 0n ? [{ account, debitPaise: v, creditPaise: 0n }] : []);
const cr = (account: AccountKey, v: bigint): Line[] => (v > 0n ? [{ account, debitPaise: 0n, creditPaise: v }] : []);

function checkInvoice(a: InvoiceAmounts) {
  for (const v of Object.values(a)) if (v < 0n) throw new UnbalancedJournalError("amounts cannot be negative");
  if (a.subtotalPaise + a.cgstPaise + a.sgstPaise + a.igstPaise !== a.totalPaise) throw new UnbalancedJournalError("total must equal subtotal + taxes");
}
export function salesInvoiceIssued(a: InvoiceAmounts): Line[] {
  checkInvoice(a);
  return assertBalanced([...dr("AR", a.totalPaise), ...cr("SALES", a.subtotalPaise), ...cr("OUTPUT_CGST", a.cgstPaise), ...cr("OUTPUT_SGST", a.sgstPaise), ...cr("OUTPUT_IGST", a.igstPaise)]);
}
export function purchaseInvoiceRecorded(a: InvoiceAmounts): Line[] {
  checkInvoice(a);
  return assertBalanced([...dr("PURCHASES", a.subtotalPaise), ...dr("INPUT_CGST", a.cgstPaise), ...dr("INPUT_SGST", a.sgstPaise), ...dr("INPUT_IGST", a.igstPaise), ...cr("AP", a.totalPaise)]);
}
/** `unapplied` = part of the receipt above the invoice's outstanding balance, held as a customer advance (never over-paying AR). */
export function paymentReceived(amount: bigint, unapplied = 0n): Line[] {
  if (amount <= 0n || unapplied < 0n || unapplied > amount) throw new UnbalancedJournalError("payment must be positive and unapplied within it");
  return assertBalanced([...dr("BANK", amount), ...cr("AR", amount - unapplied), ...cr("CUSTOMER_ADVANCES", unapplied)]);
}
export function paymentMade(amount: bigint, unapplied = 0n): Line[] {
  if (amount <= 0n || unapplied < 0n || unapplied > amount) throw new UnbalancedJournalError("payment must be positive and unapplied within it");
  return assertBalanced([...dr("AP", amount - unapplied), ...dr("SUPPLIER_ADVANCES", unapplied), ...cr("BANK", amount)]);
}
const creditTotal = (c: CreditAmounts) => {
  for (const v of Object.values(c)) if (v < 0n) throw new UnbalancedJournalError("credit amounts cannot be negative");
  return c.taxablePaise + c.cgstPaise + c.sgstPaise + c.igstPaise;
};
export function creditNoteIssued(c: CreditAmounts): Line[] {
  return assertBalanced([...dr("SALES_RETURNS", c.taxablePaise), ...dr("OUTPUT_CGST", c.cgstPaise), ...dr("OUTPUT_SGST", c.sgstPaise), ...dr("OUTPUT_IGST", c.igstPaise), ...cr("AR", creditTotal(c))]);
}
export function creditNoteReceived(c: CreditAmounts): Line[] {
  return assertBalanced([...dr("AP", creditTotal(c)), ...cr("PURCHASE_RETURNS", c.taxablePaise), ...cr("INPUT_CGST", c.cgstPaise), ...cr("INPUT_SGST", c.sgstPaise), ...cr("INPUT_IGST", c.igstPaise)]);
}
/** A reversal mirrors the original journal exactly. */
export function reversalOf(lines: readonly Line[]): Line[] {
  return assertBalanced(lines.map((l) => ({ account: l.account, debitPaise: l.creditPaise, creditPaise: l.debitPaise, memo: "Reversal" })));
}

/** Same rule the database enforces at commit: >= 2 lines, each one-sided and positive, debits = credits > 0. */
export function assertBalanced(lines: Line[]): Line[] {
  if (lines.length < 2) throw new UnbalancedJournalError("a journal needs at least two lines");
  let d = 0n, c = 0n;
  for (const l of lines) {
    if (!(l.account in CHART)) throw new UnbalancedJournalError(`unknown account ${l.account}`);
    if (l.debitPaise < 0n || l.creditPaise < 0n || (l.debitPaise === 0n) === (l.creditPaise === 0n)) throw new UnbalancedJournalError("each line must be a positive debit or a positive credit");
    d += l.debitPaise; c += l.creditPaise;
  }
  if (d !== c || d === 0n) throw new UnbalancedJournalError(`debits ${d} != credits ${c}`);
  return lines;
}
