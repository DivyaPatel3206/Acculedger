import { describe, expect, it } from "vitest";
import { auc, band, featuresFor, fitLogit, labelOf, logLoss, predictLogit, scoreOpenInvoices, type HistoryInvoice, type Label } from "../late-payment";

const add = (s: string, n: number) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const inv = (o: Partial<HistoryInvoice> & { id: string }): HistoryInvoice => ({
  customerKey: "c1", issueDate: "2026-01-01", dueDate: "2026-01-31", totalPaise: 100_000_00n, settledOn: null, open: true, ...o,
});

/** Two years of invoices: customer LATE pays 20–40 days late, customer ONTIME pays early, MIXED alternates. */
function history(): HistoryInvoice[] {
  const out: HistoryInvoice[] = [];
  let n = 0;
  for (let k = 0; k < 24; k++) {
    const issue = add("2024-06-01", k * 30);
    const due = add(issue, 30);
    out.push(inv({ id: `L${n++}`, customerKey: "LATE", issueDate: issue, dueDate: due, settledOn: add(due, 20 + (k % 3) * 10), open: false, totalPaise: 250_000_00n }));
    out.push(inv({ id: `O${n++}`, customerKey: "ONTIME", issueDate: issue, dueDate: due, settledOn: add(due, -5), open: false, totalPaise: 40_000_00n }));
    out.push(inv({ id: `M${n++}`, customerKey: "MIXED", issueDate: issue, dueDate: due, settledOn: add(due, k % 2 ? 12 : -2), open: false, totalPaise: 90_000_00n }));
  }
  return out;
}
const TODAY = "2026-06-10";

describe("late-payment labels", () => {
  it("settled after the due date is late; on or before is on time", () => {
    expect(labelOf(inv({ id: "a", settledOn: "2026-02-03", open: false }), TODAY)).toMatchObject({ late: true, daysLate: 3 });
    expect(labelOf(inv({ id: "b", settledOn: "2026-01-31", open: false }), TODAY)).toMatchObject({ late: false, daysLate: 0 });
  });
  it("open and past due is a known late outcome; open and not yet due is unlabelled; no due date is unlabelled", () => {
    expect(labelOf(inv({ id: "c", dueDate: "2026-06-01" }), TODAY)).toMatchObject({ late: true, daysLate: 9 });
    expect(labelOf(inv({ id: "d", dueDate: "2026-06-30" }), TODAY)).toBeNull();
    expect(labelOf(inv({ id: "e", dueDate: null }), TODAY)).toBeNull();
  });
});

describe("features never see the invoice's own or later outcomes", () => {
  it("only outcomes decided before the issue date count", () => {
    const prior: Label[] = [
      { id: "p1", late: true, daysLate: 30, decidedOn: "2026-01-10" },
      { id: "p2", late: true, daysLate: 30, decidedOn: "2026-03-10" }, // after issue: must be ignored
    ];
    const f = featuresFor(inv({ id: "x", issueDate: "2026-02-01", dueDate: "2026-03-01" }), new Map([["c1", prior]]), 0.3);
    // one prior late outcome, smoothed with 3 pseudo-counts at 0.3 → (1 + 0.9) / 4
    expect(f.customerLateRate).toBeCloseTo(0.475, 6);
    expect(f.recentLate).toBe(1);
    expect(f.customerAvgDaysLate).toBeCloseTo(1, 6);
    expect(f.termsMonths).toBeCloseTo(28 / 30, 6);
  });
  it("a new customer gets the organization rate and no history", () => {
    const f = featuresFor(inv({ id: "y", customerKey: "new" }), new Map(), 0.42);
    expect(f.customerLateRate).toBeCloseTo(0.42, 6);
    expect(f.logHistory).toBe(0);
  });
});

describe("metrics and logistic regression", () => {
  it("AUC and log-loss behave as defined", () => {
    expect(auc([0.9, 0.8, 0.2, 0.1], [1, 1, 0, 0])).toBe(1);
    expect(auc([0.1, 0.2, 0.8, 0.9], [1, 1, 0, 0])).toBe(0);
    expect(auc([0.5, 0.5], [1, 0])).toBe(0.5);
    expect(auc([0.5, 0.5], [1, 1])).toBeNull();
    expect(logLoss([0.5, 0.5], [1, 0])).toBeCloseTo(Math.log(2), 6);
  });
  it("learns a separable one-feature problem", () => {
    const X = Array.from({ length: 40 }, (_, i) => [i < 20 ? -1 - (i % 3) : 1 + (i % 3)]);
    const y = X.map(([v]) => (v > 0 ? 1 : 0));
    const m = fitLogit(X, y);
    expect(predictLogit(m, [2])).toBeGreaterThan(0.8);
    expect(predictLogit(m, [-2])).toBeLessThan(0.2);
  });
  it("bands", () => {
    expect([band(0.1), band(0.3), band(0.59), band(0.6)]).toEqual(["LOW", "MEDIUM", "MEDIUM", "HIGH"]);
  });
});

describe("scoring open invoices", () => {
  it("falls back to customer history when there is too little data, and says why", () => {
    const h = [
      inv({ id: "a", settledOn: "2026-02-20", open: false }),
      inv({ id: "open", issueDate: "2026-06-01", dueDate: "2026-07-01" }),
    ];
    const r = scoreOpenInvoices(h, TODAY);
    expect(r.method).toBe("customer_history");
    expect(r.selectionReason).toMatch(/Only 1 invoices with a known outcome/);
    expect(r.scored).toHaveLength(1);
    expect(r.scored[0].probability).toBeGreaterThan(0.3); // pulled up by one late outcome
  });

  it("ranks a habitually late customer above a punctual one and is deterministic", () => {
    const h = [
      ...history(),
      inv({ id: "newLate", customerKey: "LATE", issueDate: "2026-06-01", dueDate: "2026-07-01", totalPaise: 250_000_00n }),
      inv({ id: "newOn", customerKey: "ONTIME", issueDate: "2026-06-01", dueDate: "2026-07-01", totalPaise: 40_000_00n }),
      inv({ id: "newMixed", customerKey: "MIXED", issueDate: "2026-06-01", dueDate: "2026-07-01", totalPaise: 90_000_00n }),
    ];
    const r = scoreOpenInvoices(h, TODAY);
    expect(r.method).toBe("logistic_regression");
    expect(r.trainedOn).toBe(72);
    expect(r.holdout?.n).toBe(18);
    const p = Object.fromEntries(r.scored.map((s) => [s.id, s]));
    expect(p.newLate.probability).toBeGreaterThan(p.newMixed.probability);
    expect(p.newMixed.probability).toBeGreaterThan(p.newOn.probability);
    expect(p.newLate.band).toBe("HIGH");
    expect(p.newOn.band).toBe("LOW");
    expect(p.newLate.reasons.length).toBeGreaterThan(0);
    expect(scoreOpenInvoices(h, TODAY)).toEqual(r);
    // the selection is explained either way, with held-out numbers
    expect(r.selectionReason).toMatch(/log-loss/);
  });

  it("only not-yet-due open invoices are scored", () => {
    const h = [...history(), inv({ id: "overdue", customerKey: "LATE", issueDate: "2026-04-01", dueDate: "2026-05-01" })];
    const r = scoreOpenInvoices(h, TODAY);
    expect(r.scored.find((s) => s.id === "overdue")).toBeUndefined();
  });
});
