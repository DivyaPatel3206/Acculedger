import { describe, expect, it } from "vitest";
import { parseAmount, parseCsv, parseDate, parseStatement, suggestMatch, type OpenInvoice } from "../bank-statement";

describe("bank statement parsing", () => {
  it("reads quoted CSV", () => {
    expect(parseCsv('a,"b, c","d ""e"""\r\n1,2,3\n')).toEqual([["a", "b, c", 'd "e"'], ["1", "2", "3"]]);
  });
  it("reads day-first Indian dates and rejects impossible ones", () => {
    expect(parseDate("05/11/2026")).toBe("2026-11-05");
    expect(parseDate("05-11-26")).toBe("2026-11-05");
    expect(parseDate("5 Nov 2026")).toBe("2026-11-05");
    expect(parseDate("05-Nov-2026")).toBe("2026-11-05");
    expect(parseDate("2026-11-05")).toBe("2026-11-05");
    expect(parseDate("31/02/2026")).toBeNull();
    expect(parseDate("Opening balance")).toBeNull();
  });
  it("reads Indian amounts", () => {
    expect(parseAmount("1,23,456.78")).toEqual({ paise: 12345678, sign: 0 });
    expect(parseAmount("₹ 500")).toEqual({ paise: 50000, sign: 0 });
    expect(parseAmount("500.00 Dr")).toEqual({ paise: 50000, sign: -1 });
    expect(parseAmount("(1,000.5)")).toEqual({ paise: 100050, sign: -1 });
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("0.00")).toBeNull();
  });
  it("finds the header under account details and reads withdrawal/deposit columns", () => {
    const csv = [
      "Account Statement,,,,,,",
      "Account No,XXXX1234,,,,,",
      "Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance",
      '02/11/26,"NEFT CR-ASHA RETAIL-INV SL/2026/014",N12345,02/11/26,,"1,18,000.00","5,18,000.00"',
      "03/11/26,UPI/TEXSOURCE/TS-501,UPI998,03/11/26,\"1,05,000.00\",,\"4,13,000.00\"",
      "Closing balance,,,,,,",
    ].join("\n");
    const r = parseStatement(csv);
    expect(r.lines).toEqual([
      { lineNo: 4, txnDate: "2026-11-02", description: "NEFT CR-ASHA RETAIL-INV SL/2026/014", reference: "N12345", amountPaise: 11800000, balancePaise: 51800000 },
      { lineNo: 5, txnDate: "2026-11-03", description: "UPI/TEXSOURCE/TS-501", reference: "UPI998", amountPaise: -10500000, balancePaise: 41300000 },
    ]);
  });
  it("reads a single amount column with a Cr/Dr column, and skips rows it cannot place", () => {
    const csv = "Txn Date,Description,Amount,Dr/Cr,Balance\n01-Nov-2026,Opening,,,\n04-Nov-2026,IMPS from Bharat,2500.00,CR,100\n05-Nov-2026,Mystery,300.00,,90";
    const r = parseStatement(csv);
    expect(r.lines.map((l) => l.amountPaise)).toEqual([250000]);
    expect(r.skipped).toEqual([{ lineNo: 2, reason: "no amount" }, { lineNo: 4, reason: "cannot tell money in from money out" }]);
  });
  it("refuses a file without recognisable headings", () => {
    expect(() => parseStatement("a,b\n1,2")).toThrow(/column headings/);
  });
});

describe("payment matching", () => {
  const open: OpenInvoice[] = [
    { id: "s1", kind: "SALES", number: "SL/2026/014", counterparty: "Asha Retail Pvt Ltd", invoiceDate: "2026-10-20", dueDate: "2026-11-19", openPaise: 11800000 },
    { id: "s2", kind: "SALES", number: "SL/2026/015", counterparty: "Bharat Stores", invoiceDate: "2026-10-25", dueDate: "2026-11-24", openPaise: 11800000 },
    { id: "p1", kind: "PURCHASE", number: "TS-501", counterparty: "TexSource Industries", invoiceDate: "2026-10-28", dueDate: "2026-11-27", openPaise: 10500000 },
  ];
  it("matches by number, amount and party even when two invoices have the same amount", () => {
    expect(suggestMatch({ txnDate: "2026-11-02", description: "NEFT CR-ASHA RETAIL-INV SL/2026/014", reference: null, amountPaise: 11800000 }, open))
      .toMatchObject({ invoiceId: "s1", score: 1 });
  });
  it("money out matches purchases only", () => {
    expect(suggestMatch({ txnDate: "2026-11-03", description: "UPI/TEXSOURCE/TS-501", reference: null, amountPaise: -10500000 }, open)).toMatchObject({ invoiceId: "p1" });
  });
  it("does not guess between two equal candidates, or when the amount alone is weak", () => {
    expect(suggestMatch({ txnDate: "2026-11-05", description: "CASH DEPOSIT", reference: null, amountPaise: 11800000 }, open)).toBeNull();
    expect(suggestMatch({ txnDate: "2026-11-05", description: "NEFT FROM SOMEONE", reference: null, amountPaise: 500000 }, open)).toBeNull();
  });
  it("never suggests more than the balance due, or a payment dated before the invoice", () => {
    expect(suggestMatch({ txnDate: "2026-11-05", description: "SL/2026/014 ASHA", reference: null, amountPaise: 20000000 }, open)).toBeNull();
    expect(suggestMatch({ txnDate: "2026-10-01", description: "TS-501", reference: null, amountPaise: -10500000 }, open)).toBeNull();
  });
  it("suggests a part payment when the number and party are named", () => {
    expect(suggestMatch({ txnDate: "2026-11-06", description: "PART PMT SL/2026/015 BHARAT", reference: null, amountPaise: 5000000 }, open)).toMatchObject({ invoiceId: "s2", score: 0.7 });
  });
});
