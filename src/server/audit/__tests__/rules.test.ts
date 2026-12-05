import { describe, expect, it } from "vitest";
import { contentFingerprint, evaluateAll, normNumber, robust, RULES, type InvoiceFacts } from "../rules";
import { buildGraph, MAX_NODES, type EdgeTxn } from "../graph";
import { buildMessages, numbersIn, parseExplanation } from "../ai-auditor";
import { can } from "@/server/security/permissions";
import { csvCell } from "@/lib/csv";

const ORG = { gstin: "24AAACA1234A1Z1", stateCode: "24" };
const TODAY = "2026-11-21";
let n = 0;
/** A clean intra-state sales invoice: 10 × ₹100 at 18% (CGST 9% + SGST 9%). */
function inv(over: Partial<InvoiceFacts> = {}): InvoiceFacts {
  n++;
  return {
    id: `00000000-0000-0000-0000-${String(n).padStart(12, "0")}`, kind: "SALES", number: `INV-${n}`, status: "ISSUED", issueDate: "2026-10-01", dueDate: "2026-10-31", createdAt: "2026-10-01T10:00:00Z",
    sellerName: "Us", sellerGstin: ORG.gstin, buyerName: "Ravi Traders", buyerGstin: "24AAACB2230M1Z2", placeOfSupplyState: "24", supplyType: "INTRA_STATE",
    subtotalPaise: 100000n, cgstPaise: 9000n, sgstPaise: 9000n, igstPaise: 0n, otherChargesPaise: 0n, taxPaise: 18000n, totalPaise: 118000n, paidPaise: 0n, creditedPaise: 0n,
    partyKey: "cust-ravi", partyLabel: "Ravi Traders", partyGstinOnFile: "24AAACB2230M1Z2", partyId: "p1",
    items: [{ lineNo: 1, description: "Steel rod", quantity: "10.000", unitPricePaise: 10000n, discountPaise: 0n, taxRateBp: 1800, taxablePaise: 100000n, taxPaise: 18000n, totalPaise: 118000n }],
    payments: [], shared: null, ...over,
  };
}
const run = (list: InvoiceFacts[], s = {}) => evaluateAll(list, ORG, TODAY, s);
const ids = (list: InvoiceFacts[], s = {}) => run(list, s).map((f) => f.ruleId).sort();

describe("rule catalogue", () => {
  it("every rule is identified, versioned, typed and described", () => {
    for (const r of RULES) { expect(r.id).toMatch(/^[A-Z]+\.[A-Z_]+$/); expect(r.version).toBeGreaterThan(0); expect(["DETERMINISTIC", "STATISTICAL"]).toContain(r.detection); expect(r.description.length).toBeGreaterThan(20); }
    expect(new Set(RULES.map((r) => r.id)).size).toBe(RULES.length);
  });
  it("a clean invoice raises nothing", () => expect(run([inv()])).toEqual([]));
  it("no finding asserts fraud", () => {
    const all = run([inv({ cgstPaise: 1n, sgstPaise: 1n, taxPaise: 2n, totalPaise: 100002n }), inv({ number: "INV-X", status: "PAID" }), inv({ number: "inv x" })]);
    for (const f of all) expect(`${f.title} ${f.why}`).not.toMatch(/\bfraud(ulent)?\b|\bcheat/i);
  });
});

describe("duplicates", () => {
  it("normalises invoice numbers", () => expect(normNumber(" inv-007 / a")).toBe(normNumber("INV007A")));
  it("same number + counterparty is one grouped HIGH alert", () => {
    const a = inv({ number: "INV-77" }), b = inv({ number: "inv 77", issueDate: "2026-10-05" });
    const f = run([a, b]).filter((x) => x.ruleId === "DUP.INVOICE_NUMBER");
    expect(f).toHaveLength(1);
    expect(f[0].severity).toBe("HIGH");
    expect(f[0].affected.map((x) => x.id).sort()).toEqual([a.id, b.id].sort());
    expect(f[0].fingerprint).toBe(run([b, a]).find((x) => x.ruleId === "DUP.INVOICE_NUMBER")!.fingerprint);
  });
  it("is CRITICAL when both copies carry payments of the same amount", () => {
    const a = inv({ number: "P-1", status: "PAID", paidPaise: 118000n, kind: "PURCHASE" }), b = inv({ number: "P-1", status: "PAID", paidPaise: 118000n, kind: "PURCHASE", issueDate: "2026-10-02" });
    expect(run([a, b]).find((x) => x.ruleId === "DUP.INVOICE_NUMBER")?.severity).toBe("CRITICAL");
  });
  it("ignores void/cancelled copies and other counterparties", () => {
    expect(ids([inv({ number: "A-1" }), inv({ number: "A-1", status: "VOID" })])).not.toContain("DUP.INVOICE_NUMBER");
    expect(ids([inv({ number: "A-2" }), inv({ number: "A-2", partyKey: "other" })])).not.toContain("DUP.INVOICE_NUMBER");
  });
  it("detects re-keyed duplicates by content fingerprint", () => {
    const a = inv(), b = inv();
    expect(contentFingerprint(a)).toBe(contentFingerprint(b));
    expect(ids([a, b])).toContain("DUP.CONTENT");
  });
  it("flags repeated amounts within the window as a STATISTICAL pattern only", () => {
    const a = inv({ items: [] }), b = inv({ items: [], issueDate: "2026-10-04" }), c = inv({ items: [], issueDate: "2026-11-20" });
    const f = run([a, b, c]).filter((x) => x.ruleId === "DUP.REPEATED_AMOUNT");
    expect(f).toHaveLength(1);
    expect(f[0].detection).toBe("STATISTICAL");
  });
});

describe("tax and arithmetic", () => {
  it("GST heads not adding up", () => {
    const f = run([inv({ cgstPaise: 0n, sgstPaise: 0n })]).find((x) => x.ruleId === "GST.ARITHMETIC")!;
    expect(f.facts[0]).toMatchObject({ label: "Tax heads", value: "CGST/SGST/IGST all zero" });
  });
  it("line tax not matching the rate, and invalid slabs", () => {
    const x = inv({ items: [{ lineNo: 1, description: "Rod", quantity: "10", unitPricePaise: 10000n, discountPaise: 0n, taxRateBp: 1700, taxablePaise: 100000n, taxPaise: 18000n, totalPaise: 118000n }] });
    const f = run([x]).find((r) => r.ruleId === "GST.RATE")!;
    expect(f.facts.map((y) => y.label)).toEqual(["Line 1 rate", "Line 1 tax (Rod)"]);
  });
  it("IGST on an intra-state supply / unequal CGST and SGST", () => {
    expect(ids([inv({ cgstPaise: 0n, sgstPaise: 0n, igstPaise: 18000n })])).toContain("GST.SUPPLY_TYPE");
    expect(ids([inv({ cgstPaise: 10000n, sgstPaise: 8000n })])).toContain("GST.SUPPLY_TYPE");
    expect(ids([inv({ placeOfSupplyState: "27", buyerGstin: "27AAACB2230M1Z0", cgstPaise: 0n, sgstPaise: 0n, igstPaise: 18000n })])).not.toContain("GST.SUPPLY_TYPE");
  });
  it("quantity × price vs line value (with discount and tolerance)", () => {
    const ok = inv({ items: [{ lineNo: 1, description: "Rod", quantity: "2.5", unitPricePaise: 40000n, discountPaise: 0n, taxRateBp: 1800, taxablePaise: 100000n, taxPaise: 18000n, totalPaise: 118000n }] });
    expect(ids([ok])).not.toContain("LINE.MATH");
    const bad = inv({ items: [{ lineNo: 1, description: "Rod", quantity: "10", unitPricePaise: 10000n, discountPaise: 5000n, taxRateBp: 1800, taxablePaise: 100000n, taxPaise: 18000n, totalPaise: 118000n }] });
    expect(run([bad]).find((x) => x.ruleId === "LINE.MATH")?.facts[0].expected).toContain("₹950.00");
  });
});

describe("identity and GSTIN", () => {
  it("missing supplier GSTIN on a taxed purchase is HIGH; invalid checksum is MEDIUM", () => {
    expect(run([inv({ kind: "PURCHASE", sellerGstin: "", buyerGstin: ORG.gstin })]).find((x) => x.ruleId === "GSTIN.INVALID")?.severity).toBe("HIGH");
    expect(run([inv({ buyerGstin: "24AAACB2230M1Z9", partyGstinOnFile: null })]).find((x) => x.ruleId === "GSTIN.INVALID")?.severity).toBe("MEDIUM");
  });
  it("seller GSTIN on our sales invoice differs from our registration", () => {
    expect(ids([inv({ sellerGstin: "27AAACA1234A1Z5" })])).toContain("IDENTITY.MISMATCH");
  });
  it("counterparty GSTIN differs from the party on file", () => {
    expect(run([inv({ partyGstinOnFile: "24AAACB9999M1Z1" })]).find((x) => x.ruleId === "IDENTITY.MISMATCH")?.facts[0].label).toBe("Counterparty GSTIN");
  });
});

describe("payments and disputes", () => {
  it("paid amount must equal settled, non-reversed payments", () => {
    const pays = [{ id: "p1", direction: "IN" as const, status: "MANUALLY_RECORDED", amountPaise: 50000n, reversed: false, reconciliation: null, createdAt: "2026-10-02" }, { id: "p2", direction: "IN" as const, status: "CAPTURED", amountPaise: 68000n, reversed: true, reconciliation: null, createdAt: "2026-10-03" }];
    const f = run([inv({ status: "PAID", paidPaise: 118000n, payments: pays })]).find((x) => x.ruleId === "PAYMENT.BALANCE")!;
    expect(f.facts.map((x) => x.label)).toEqual(["Paid amount on invoice"]);
    expect(f.facts[0].expected).toBe("₹500.00 from settled, non-reversed payments");
    expect(f.affected.filter((a) => a.type === "payment")).toHaveLength(2);
    expect(ids([inv({ status: "PARTIALLY_PAID", paidPaise: 50000n, payments: [pays[0]] })])).not.toContain("PAYMENT.BALANCE");
  });
  it("invoice changed after sharing, paid while disputed, stale dispute", () => {
    const f = run([inv({ status: "PAID", paidPaise: 118000n, payments: [{ id: "p", direction: "IN", status: "CAPTURED", amountPaise: 118000n, reversed: false, reconciliation: null, createdAt: "x" }], shared: { id: "s1", status: "DISPUTED", snapshotTotalPaise: 100000n, openCases: [{ id: "c1", ageDays: 20, category: "TOTAL_MISMATCH" }] } })]).find((x) => x.ruleId === "DISPUTE.MISMATCH")!;
    expect(f.severity).toBe("HIGH");
    expect(f.facts).toHaveLength(3);
    expect(f.affected.map((a) => a.type)).toEqual(["invoice", "shared_transaction", "dispute"]);
  });
});

describe("statistical rules need history", () => {
  const history = Array.from({ length: 12 }, (_, i) => inv({ items: [], number: `H-${i}`, partyKey: `p${i}`, issueDate: `2026-0${(i % 9) + 1}-1${i % 9}`, totalPaise: BigInt(100000 + i * 1000) }));
  it("robust statistics", () => expect(robust([1, 2, 3, 4, 100])).toEqual({ median: 3, mad: 1.4826 }));
  it("no large-value alert without enough history", () => {
    expect(ids([inv({ items: [], totalPaise: 5_000_000n, issueDate: "2026-11-01" })])).not.toContain("STAT.LARGE_VALUE");
  });
  it("flags a value far above the robust baseline, labelled STATISTICAL", () => {
    const big = inv({ items: [], partyKey: "new", totalPaise: 5_000_000n, subtotalPaise: 5_000_000n - 18000n, issueDate: "2026-11-01" });
    const f = run([...history, big]).find((x) => x.ruleId === "STAT.LARGE_VALUE" && x.entity.id === big.id)!;
    expect(f.detection).toBe("STATISTICAL");
    expect(f.severity).toBe("HIGH"); // > 10× the median
    expect(f.why).toMatch(/not evidence/);
  });
  it("future-dated invoices and settings can disable or re-grade rules", () => {
    const fut = inv({ issueDate: "2027-01-01" });
    expect(run([fut]).find((x) => x.ruleId === "STAT.TIMING")?.severity).toBe("MEDIUM");
    expect(ids([fut], { "STAT.TIMING": { enabled: false } })).not.toContain("STAT.TIMING");
    expect(run([inv({ cgstPaise: 0n, sgstPaise: 0n })], { "GST.ARITHMETIC": { enabled: true, severity: "CRITICAL" } }).find((x) => x.ruleId === "GST.ARITHMETIC")?.severity).toBe("CRITICAL");
  });
});

describe("transaction graph", () => {
  const t = (i: number, over: Partial<EdgeTxn> = {}): EdgeTxn => ({ id: `t${i}`, invoiceId: `i${i}`, invoiceNumber: `INV-${i}`, direction: "OUT", counterpartyKey: `c${i % 3}`, counterpartyLabel: `Cust ${i % 3}`, counterpartyKind: "PARTY", totalPaise: 1000n, taxPaise: 180n, date: `2026-10-${String(10 + (i % 9)).padStart(2, "0")}`, status: "ISSUED", paymentStatus: "UNPAID", confirmation: "NOT_SHARED", openAlerts: 0, maxSeverity: null, ...over });
  it("aggregates into directed edges and highlights flagged ones", () => {
    const g = buildGraph({ id: "me", label: "Me" }, [t(0), t(3, { openAlerts: 1, maxSeverity: "HIGH" }), t(1), t(2, { direction: "IN" })]);
    expect(g.nodes.map((x) => x.id)).toEqual(["me", "c0", "c1", "c2"]);
    const e0 = g.edges.find((e) => e.id === "OUT|c0")!;
    expect(e0).toMatchObject({ from: "me", to: "c0", count: 2, totalPaise: 2000n, flagged: true, maxSeverity: "HIGH" });
    expect(g.edges.find((e) => e.id === "IN|c2")).toMatchObject({ from: "c2", to: "me" });
    expect(g.nodes.find((x) => x.id === "c0")?.flagged).toBe(true);
  });
  it("is bounded", () => {
    const many = Array.from({ length: 200 }, (_, i) => t(i, { counterpartyKey: `k${i}`, counterpartyLabel: `K${i}` }));
    const g = buildGraph({ id: "me", label: "Me" }, many);
    expect(g.nodes).toHaveLength(MAX_NODES + 1);
    expect(g.truncatedNodes).toBe(200 - MAX_NODES);
  });
});

describe("AI auditor guardrails", () => {
  const input = { ruleId: "GST.ARITHMETIC", ruleTitle: "GST totals", detection: "DETERMINISTIC", severity: "HIGH", title: "x", why: "y", facts: [{ label: "Sum of line tax", value: "₹1,800.00", expected: "₹2,000.00" }], missingEvidence: ["original"], transaction: { number: "INV-1", gstin: "24AAACB2230M1Z2", totalRupees: "11800.00" }, comparison: { medianTotalRupees: "9500.00" } };
  const ok = JSON.stringify({ summary: "Line tax totals ₹1,800.00 but the header shows ₹2,000.00.", benignExplanations: ["Rounding per line"], missingEvidence: ["Original invoice"], investigationSteps: ["Compare with the PDF", "Ask the accountant"] });
  it("prompt carries the evidence, masks identifiers and forbids accusations", () => {
    const m = buildMessages(input);
    expect(m[0].content).toMatch(/Never state or imply that anyone committed fraud/);
    expect(m[1].content).toContain("₹1,800.00");
    expect(m[1].content).not.toContain("24AAACB2230M1Z2");
  });
  it("accepts a grounded reply and rejects accusations, actions, invented numbers and junk", () => {
    expect(parseExplanation("```json\n" + ok + "\n```", numbersIn(input))?.investigationSteps).toHaveLength(2);
    expect(parseExplanation(ok.replace("Rounding per line", "This is clearly fraud"), numbersIn(input))).toBeNull();
    expect(parseExplanation(ok.replace("Ask the accountant", "I have closed the alert"), numbersIn(input))).toBeNull();
    expect(parseExplanation(ok.replace("₹2,000.00", "₹7,777.00"), numbersIn(input))).toBeNull();
    expect(parseExplanation("not json", numbersIn(input))).toBeNull();
  });
});

describe("Day 7 permissions", () => {
  const ORG = "00000000-0000-0000-0000-00000000000a";
  const eng = (scopes: string[]) => ({ userId: "u", persona: "AUDITOR" as const, engagement: { orgId: ORG, scopes, periodStart: new Date("2026-01-01"), periodEnd: new Date("2026-12-31"), status: "ACTIVE" as const } });
  const mem = (role: "OWNER" | "ACCOUNTANT" | "STAFF") => ({ userId: "m", persona: "RETAILER" as const, membership: { orgId: ORG, role, orgType: "RETAILER" as const } });
  it("auditors may investigate only with the risk scope, and never write business data", () => {
    expect(can(eng(["risk"]), "risk:write", { orgId: ORG })).toBe(true);
    expect(can(eng(["sales"]), "risk:write", { orgId: ORG })).toBe(false);
    expect(can(eng(["risk", "sales"]), "sales:write", { orgId: ORG })).toBe(false);
    expect(can(eng(["risk"]), "risk:manage", { orgId: ORG })).toBe(false);
    expect(can(eng(["risk"]), "risk:write", { orgId: "other" })).toBe(false);
  });
  it("members: owner manages, accountant investigates, staff has no risk/funding/investment access", () => {
    expect(can(mem("OWNER"), "risk:manage", { orgId: ORG })).toBe(true);
    expect(can(mem("ACCOUNTANT"), "risk:write", { orgId: ORG })).toBe(true);
    expect(can(mem("ACCOUNTANT"), "investments:manage", { orgId: ORG })).toBe(false);
    for (const a of ["risk:read", "funding:read", "investments:read"] as const) expect(can(mem("STAFF"), a, { orgId: ORG })).toBe(false);
  });
});

describe("audit report CSV", () => {
  it("quotes and neutralises formula injection", () => {
    expect(csvCell("=HYPERLINK(\"http://x\")")).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(csvCell("+91 98765")).toBe("'+91 98765");
    expect(csvCell("-5")).toBe("'-5");
    expect(csvCell("a,b")).toBe('"a,b"');
    expect(csvCell(null)).toBe("");
    expect(csvCell("plain")).toBe("plain");
  });
});
