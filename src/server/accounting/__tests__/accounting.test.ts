import { describe, expect, it } from "vitest";
import { CHART, type AccountKey } from "@/server/accounting/chart";
import { UnbalancedJournalError, assertBalanced, creditNoteIssued, creditNoteReceived, paymentMade, paymentReceived, purchaseInvoiceRecorded, reversalOf, salesInvoiceIssued, type Line } from "@/server/accounting/posting-rules";
import { ageing, balances, byMonth, gstHeads, monthRange, profitAndLoss, topGroups } from "@/server/accounting/reports";

const inv = { subtotalPaise: 500000n, cgstPaise: 0n, sgstPaise: 0n, igstPaise: 90000n, totalPaise: 590000n };
const intra = { subtotalPaise: 500000n, cgstPaise: 45000n, sgstPaise: 45000n, igstPaise: 0n, totalPaise: 590000n };
const toRows = (...journals: Line[][]) => journals.flat().map((l) => ({ code: CHART[l.account].code, debitPaise: l.debitPaise, creditPaise: l.creditPaise }));
const sum = (ls: Line[], side: "debitPaise" | "creditPaise") => ls.reduce((a, l) => a + l[side], 0n);
const touches = (ls: Line[], k: AccountKey) => ls.some((l) => l.account === k);

describe("posting rules", () => {
  it("sales invoice: AR and output GST, never cash", () => {
    const l = salesInvoiceIssued(intra);
    expect(sum(l, "debitPaise")).toBe(590000n);
    expect(sum(l, "creditPaise")).toBe(590000n);
    expect(touches(l, "AR")).toBe(true);
    expect(touches(l, "BANK")).toBe(false);
    expect(l.filter((x) => x.account.startsWith("OUTPUT_")).map((x) => x.creditPaise)).toEqual([45000n, 45000n]);
  });
  it("purchase invoice: purchases, input GST (potential ITC) and AP", () => {
    const l = purchaseInvoiceRecorded(inv);
    expect(l).toEqual([
      { account: "PURCHASES", debitPaise: 500000n, creditPaise: 0n },
      { account: "INPUT_IGST", debitPaise: 90000n, creditPaise: 0n },
      { account: "AP", debitPaise: 0n, creditPaise: 590000n },
    ]);
  });
  it("payments move cash against AR/AP", () => {
    expect(paymentReceived(1000n).map((x) => x.account)).toEqual(["BANK", "AR"]);
    expect(paymentMade(1000n).map((x) => x.account)).toEqual(["AP", "BANK"]);
    expect(() => paymentReceived(0n)).toThrow(UnbalancedJournalError);
  });
  it("credit notes reduce revenue/purchases and the GST head on each side", () => {
    const c = { taxablePaise: 100000n, cgstPaise: 0n, sgstPaise: 0n, igstPaise: 18000n };
    const s = creditNoteIssued(c), b = creditNoteReceived(c);
    expect(s.find((x) => x.account === "AR")?.creditPaise).toBe(118000n);
    expect(b.find((x) => x.account === "AP")?.debitPaise).toBe(118000n);
    expect(b.find((x) => x.account === "INPUT_IGST")?.creditPaise).toBe(18000n);
  });
  it("a reversal mirrors the original and nets to zero", () => {
    const o = salesInvoiceIssued(inv), r = reversalOf(o);
    const b = balances(toRows(o, r));
    for (const v of Object.values(b)) expect(v).toBe(0n);
  });
  it("refuses unbalanced, negative or inconsistent journals", () => {
    expect(() => salesInvoiceIssued({ ...inv, totalPaise: 590001n })).toThrow(UnbalancedJournalError);
    expect(() => salesInvoiceIssued({ ...inv, subtotalPaise: -1n, totalPaise: 89999n })).toThrow(UnbalancedJournalError);
    expect(() => assertBalanced([{ account: "AR", debitPaise: 5n, creditPaise: 0n }, { account: "SALES", debitPaise: 0n, creditPaise: 4n }])).toThrow(UnbalancedJournalError);
    expect(() => assertBalanced([{ account: "AR", debitPaise: 5n, creditPaise: 5n }, { account: "SALES", debitPaise: 0n, creditPaise: 0n }])).toThrow(UnbalancedJournalError);
    expect(() => assertBalanced([{ account: "AR", debitPaise: 5n, creditPaise: 0n }])).toThrow(UnbalancedJournalError);
  });
});

describe("derived figures", () => {
  it("issued invoice is a receivable, not cash; payment moves it to cash; reversal restores it", () => {
    const issued = salesInvoiceIssued(intra);
    let b = balances(toRows(issued));
    expect([b.AR, b.BANK, b.SALES]).toEqual([590000n, 0n, 500000n]);
    const pay = paymentReceived(200000n);
    b = balances(toRows(issued, pay));
    expect([b.AR, b.BANK]).toEqual([390000n, 200000n]);
    b = balances(toRows(issued, pay, reversalOf(pay)));
    expect([b.AR, b.BANK]).toEqual([590000n, 0n]);
  });
  it("P&L excludes GST and nets credit notes", () => {
    const b = balances(toRows(salesInvoiceIssued(inv), creditNoteIssued({ taxablePaise: 100000n, cgstPaise: 0n, sgstPaise: 0n, igstPaise: 18000n }), purchaseInvoiceRecorded({ subtotalPaise: 200000n, cgstPaise: 18000n, sgstPaise: 18000n, igstPaise: 0n, totalPaise: 236000n })));
    const p = profitAndLoss(b);
    expect(p).toMatchObject({ grossSalesPaise: 500000n, salesCreditNotesPaise: 100000n, netSalesPaise: 400000n, netPurchasesPaise: 200000n, profitPaise: 200000n });
    expect(gstHeads(b)).toEqual({ output: { cgstPaise: 0n, sgstPaise: 0n, igstPaise: 72000n }, input: { cgstPaise: 18000n, sgstPaise: 18000n, igstPaise: 0n } });
    expect(b.AR).toBe(472000n);
  });
  it("unknown account codes are ignored rather than misclassified", () => {
    expect(balances([{ code: "9999", debitPaise: 5n, creditPaise: 0n }]).AR).toBe(0n);
  });
  it("ageing: outstanding net of payments and credit notes; overdue only past due date", () => {
    const d = (s: string) => new Date(`${s}T00:00:00Z`);
    const a = ageing([
      { id: "1", totalPaise: 1000n, paidPaise: 0n, creditedPaise: 0n, issueDate: d("2026-01-01"), dueDate: d("2026-03-01") }, // 100+ days late
      { id: "2", totalPaise: 1000n, paidPaise: 400n, creditedPaise: 100n, issueDate: d("2026-05-01"), dueDate: d("2026-06-01") }, // 10 days late, 500 open
      { id: "3", totalPaise: 1000n, paidPaise: 0n, creditedPaise: 0n, issueDate: d("2026-06-01"), dueDate: d("2026-07-01") }, // not due
      { id: "4", totalPaise: 1000n, paidPaise: 1000n, creditedPaise: 0n, issueDate: d("2026-01-01"), dueDate: d("2026-01-02") }, // settled
      { id: "5", totalPaise: 1000n, paidPaise: 0n, creditedPaise: 0n, issueDate: d("2026-01-01"), dueDate: null }, // no due date
    ], d("2026-06-11"));
    expect(a.outstandingPaise).toBe(3500n);
    expect(a.overduePaise).toBe(1500n);
    expect(a.overdueCount).toBe(2);
    expect(a.buckets.map((x) => x.paise)).toEqual([2000n, 500n, 0n, 0n, 1000n]);
  });
  it("month buckets and top groups", () => {
    const m = monthRange(new Date("2026-03-15T00:00:00Z"), 3);
    expect(m).toEqual(["2026-01", "2026-02", "2026-03"]);
    const rows = [{ d: "2026-01-05", v: 5n }, { d: "2026-03-31", v: 7n }, { d: "2025-12-31", v: 100n }, { d: "2026-03-01", v: 1n }];
    expect(byMonth(rows, m, (r) => new Date(`${r.d}T00:00:00Z`), (r) => r.v)).toEqual([5n, 0n, 8n]);
    const g = topGroups([{ key: "a", label: "A", value: 5n }, { key: "b", label: "B", value: 9n }, { key: "a", label: "A", value: 5n }, { key: "c", label: "C", value: 1n }], 2);
    expect(g).toEqual([{ label: "A", value: 10n }, { label: "B", value: 9n }, { label: "Other", value: 1n }]);
  });
});
