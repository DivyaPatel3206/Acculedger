import { describe, expect, it } from "vitest";
import { booksOnly, reconcile, type BankEntry, type BookPayment } from "../reconcile";

const L = (id: string, txnDate: string, amountPaise: number, description = "NEFT", reference: string | null = null): BankEntry => ({ id, txnDate, amountPaise, description, reference });
const P = (id: string, direction: "IN" | "OUT", amountPaise: number, date: string, o: Partial<BookPayment> = {}): BookPayment => ({ id, direction, amountPaise, date, method: "BANK_TRANSFER", reference: null, invoiceNumber: null, ...o });

describe("passbook reconciliation", () => {
  it("links an entry to the one recorded payment with the same amount and direction nearby", () => {
    const r = reconcile([L("l1", "2026-11-03", 118000_00)], [P("p1", "IN", 118000_00, "2026-11-02"), P("p2", "OUT", 118000_00, "2026-11-02")]);
    expect(r).toEqual({ pairs: [{ lineId: "l1", paymentId: "p1", reason: "same amount, 1 day later in the bank" }], ambiguous: [] });
  });
  it("does not link across direction, amount or a date too far apart", () => {
    expect(reconcile([L("l1", "2026-11-03", -500_00)], [P("p1", "IN", 500_00, "2026-11-03")]).pairs).toEqual([]);
    expect(reconcile([L("l1", "2026-11-03", 500_01)], [P("p1", "IN", 500_00, "2026-11-03")]).pairs).toEqual([]);
    expect(reconcile([L("l1", "2026-11-10", 500_00)], [P("p1", "IN", 500_00, "2026-11-03")]).pairs).toEqual([]);
  });
  it("gives cheques time to clear", () => {
    expect(reconcile([L("l1", "2026-11-12", 500_00)], [P("p1", "IN", 500_00, "2026-11-03", { method: "CHEQUE" })]).pairs).toHaveLength(1);
  });
  it("uses the narration to choose between equal payments, and leaves a true tie to a person", () => {
    const pays = [P("a", "IN", 1000_00, "2026-11-01", { invoiceNumber: "SL/2026/014" }), P("b", "IN", 1000_00, "2026-11-01", { invoiceNumber: "SL/2026/015" })];
    expect(reconcile([L("l1", "2026-11-02", 1000_00, "NEFT CR SL/2026/015 BHARAT")], pays).pairs[0].paymentId).toBe("b");
    expect(reconcile([L("l1", "2026-11-02", 1000_00, "CASH DEPOSIT")], pays)).toEqual({ pairs: [], ambiguous: ["l1"] });
  });
  it("uses each payment once: two equal entries take two equal payments", () => {
    const r = reconcile([L("l1", "2026-11-02", -700_00, "UPI REF111", "REF111"), L("l2", "2026-11-03", -700_00, "UPI REF222", "REF222")],
      [P("a", "OUT", 700_00, "2026-11-02", { reference: "REF222" }), P("b", "OUT", 700_00, "2026-11-02", { reference: "REF111" })]);
    expect(r.pairs.map((p) => [p.lineId, p.paymentId])).toEqual([["l1", "b"], ["l2", "a"]]);
  });
  it("lists recorded payments the bank has not shown yet, ignoring cash and very recent ones", () => {
    const pays = [P("a", "IN", 1, "2026-11-05"), P("b", "IN", 1, "2026-11-05", { method: "CASH" }), P("c", "IN", 1, "2026-11-29"), P("d", "IN", 1, "2026-11-06")];
    expect(booksOnly(pays, new Set(["d"]), { from: "2026-11-01", to: "2026-11-30" }).map((p) => p.id)).toEqual(["a"]);
  });
});
