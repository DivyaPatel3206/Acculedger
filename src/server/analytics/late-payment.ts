/**
 * Late-payment risk for open sales invoices. Pure and deterministic; trained per organization on its OWN invoice and
 * payment history, never on another organization's data and never by a language model.
 *
 * Approach follows the invoice-to-cash literature (Zeng et al., KDD 2008, doi:10.1145/1401890.1402014; Appel et al.,
 * arXiv:2008.07363): predict whether an invoice will be settled after its due date from the customer's past payment
 * behaviour, with recent behaviour weighted in, plus invoice size and credit terms.
 *
 * Labels. A sales invoice with a due date is LATE if it was fully settled after the due date, or is still open and
 * already past due on the scoring date (a known outcome even though unpaid). It is ON TIME if fully settled on or
 * before the due date. Open invoices that are not yet due are unlabelled: they are what we score.
 *
 * Features use only information available when the invoice was issued (customer history strictly before the
 * issue date), so training examples never see their own outcome.
 *
 * Model choice is checked, not assumed: a time-ordered split holds out the most recent quarter of labelled
 * invoices; logistic regression is used only when it beats the history baseline (smoothed per-customer late rate)
 * on held-out log-loss. Otherwise the baseline is used and the reason says so. Output is a probability and a band,
 * never a statement about the customer's intent.
 */

export type HistoryInvoice = {
  id: string;
  customerKey: string; // customer id, else GSTIN, else normalised name
  issueDate: string; // YYYY-MM-DD
  dueDate: string | null;
  totalPaise: bigint;
  /** Date the invoice became fully settled (payments + credit notes ≥ total), or null if still open. */
  settledOn: string | null;
  open: boolean;
};

export const FEATURES = ["customerLateRate", "customerAvgDaysLate", "recentLate", "logAmount", "termsMonths", "logHistory"] as const;
export type FeatureName = (typeof FEATURES)[number];
export const MIN_TRAIN = 30; // labelled invoices needed before a model is fitted
export const MIN_CLASS = 5; // of each class
export const NEUTRAL_RATE = 0.3;
const PRIOR_WEIGHT = 3; // Beta-prior pseudo-count for smoothing a customer's late rate toward the org rate

const day = (s: string) => Math.round(Date.parse(`${s}T00:00:00Z`) / 86_400_000);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export type Label = { id: string; late: boolean; daysLate: number; decidedOn: string };

/** Outcome of an invoice as of `today`, or null when it cannot be known yet. */
export function labelOf(inv: HistoryInvoice, today: string): Label | null {
  if (!inv.dueDate) return null;
  if (inv.settledOn) {
    const late = day(inv.settledOn) > day(inv.dueDate);
    return { id: inv.id, late, daysLate: Math.max(0, day(inv.settledOn) - day(inv.dueDate)), decidedOn: inv.settledOn };
  }
  if (inv.open && day(today) > day(inv.dueDate)) {
    // Known late, but how late is still growing: count days so far.
    return { id: inv.id, late: true, daysLate: day(today) - day(inv.dueDate), decidedOn: addDay(inv.dueDate, 1) };
  }
  return null;
}
const addDay = (s: string, n: number) => new Date((day(s) + n) * 86_400_000).toISOString().slice(0, 10);

/**
 * Feature vector for `inv`, using only outcomes that were already decided before its issue date.
 * `orgRate` is the organization-wide late rate over that same prior window (the smoothing target).
 */
export function featuresFor(inv: HistoryInvoice, priorByCustomer: ReadonlyMap<string, Label[]>, orgRate: number): Record<FeatureName, number> {
  const mine = (priorByCustomer.get(inv.customerKey) ?? []).filter((l) => day(l.decidedOn) < day(inv.issueDate));
  const lateN = mine.filter((l) => l.late).length;
  const rate = (lateN + PRIOR_WEIGHT * orgRate) / (mine.length + PRIOR_WEIGHT);
  const avgLate = mine.length ? mine.reduce((s, l) => s + Math.min(l.daysLate, 90), 0) / mine.length : 0;
  const recent = [...mine].sort((a, b) => day(b.decidedOn) - day(a.decidedOn))[0];
  const rupees = Number(inv.totalPaise) / 100;
  const terms = inv.dueDate ? Math.max(0, day(inv.dueDate) - day(inv.issueDate)) : 0;
  return {
    customerLateRate: rate,
    customerAvgDaysLate: avgLate / 30,
    recentLate: recent ? (recent.late ? 1 : 0) : orgRate,
    logAmount: Math.log10(Math.max(1, rupees)),
    termsMonths: clamp(terms / 30, 0, 6),
    logHistory: Math.log1p(mine.length),
  };
}

// ───────────── logistic regression (batch gradient descent, L2, standardised inputs) ─────────────
export type Logit = { weights: number[]; bias: number; mean: number[]; scale: number[] };
const sigmoid = (z: number) => 1 / (1 + Math.exp(-clamp(z, -30, 30)));

export function fitLogit(X: readonly number[][], y: readonly number[], opts: { l2?: number; iters?: number; lr?: number } = {}): Logit {
  const n = X.length, d = X[0]?.length ?? 0;
  const mean = Array.from({ length: d }, (_, j) => X.reduce((s, r) => s + r[j], 0) / n);
  const scale = Array.from({ length: d }, (_, j) => Math.sqrt(X.reduce((s, r) => s + (r[j] - mean[j]) ** 2, 0) / n) || 1);
  const Z = X.map((r) => r.map((v, j) => (v - mean[j]) / scale[j]));
  const w = Array(d).fill(0);
  const pos = y.reduce((s, v) => s + v, 0);
  let b = Math.log((pos + 0.5) / (n - pos + 0.5));
  const l2 = opts.l2 ?? 0.1, lr = opts.lr ?? 0.3, iters = opts.iters ?? 600;
  for (let it = 0; it < iters; it++) {
    const gw = Array(d).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      const e = sigmoid(b + Z[i].reduce((s, v, j) => s + v * w[j], 0)) - y[i];
      gb += e;
      for (let j = 0; j < d; j++) gw[j] += e * Z[i][j];
    }
    for (let j = 0; j < d; j++) w[j] -= lr * (gw[j] / n + (l2 * w[j]) / n);
    b -= lr * (gb / n);
  }
  return { weights: w, bias: b, mean, scale };
}
export const predictLogit = (m: Logit, x: readonly number[]) => sigmoid(m.bias + x.reduce((s, v, j) => s + ((v - m.mean[j]) / m.scale[j]) * m.weights[j], 0));

// ───────────── metrics ─────────────
export function logLoss(p: readonly number[], y: readonly number[]): number {
  const eps = 1e-6;
  return p.reduce((s, v, i) => s - (y[i] ? Math.log(clamp(v, eps, 1 - eps)) : Math.log(clamp(1 - v, eps, 1 - eps))), 0) / Math.max(1, p.length);
}
/** Area under the ROC curve (Mann–Whitney), ties counted half. null when a class is missing. */
export function auc(p: readonly number[], y: readonly number[]): number | null {
  const pos = p.filter((_, i) => y[i] === 1), neg = p.filter((_, i) => y[i] === 0);
  if (!pos.length || !neg.length) return null;
  let s = 0;
  for (const a of pos) for (const b of neg) s += a > b ? 1 : a === b ? 0.5 : 0;
  return s / (pos.length * neg.length);
}

// ───────────── end to end ─────────────
export type RiskBand = "LOW" | "MEDIUM" | "HIGH";
export const band = (p: number): RiskBand => (p >= 0.6 ? "HIGH" : p >= 0.3 ? "MEDIUM" : "LOW");
export type Scored = { id: string; probability: number; band: RiskBand; reasons: string[] };
export type RiskModel = {
  method: "logistic_regression" | "customer_history";
  selectionReason: string;
  trainedOn: number;
  lateShare: number | null;
  holdout: { n: number; logLoss: number | null; baselineLogLoss: number | null; auc: number | null } | null;
  scored: Scored[];
  limitations: string[];
};

/** [text when the feature is above this business's average, text when below]. */
const REASON: Record<FeatureName, [string, string]> = {
  customerLateRate: ["this customer has often paid late before", "this customer has usually paid on time"],
  customerAvgDaysLate: ["this customer's past delays ran long", "this customer's past delays were short"],
  recentLate: ["the customer's most recent invoice was paid late", "the customer's most recent invoice was paid on time"],
  logAmount: ["the amount is larger than usual", "the amount is smaller than usual"],
  termsMonths: ["the credit period is longer than usual", "the credit period is shorter than usual"],
  logHistory: ["there is a long payment history with this customer", "there is little payment history with this customer"],
};

export function scoreOpenInvoices(invoices: readonly HistoryInvoice[], today: string): RiskModel {
  const limitations = [
    "Learned only from this organization's own recorded invoices and payments; unrecorded payments make customers look later than they are.",
    "A probability, not a prediction about any person's intent. Use it to order follow-ups, not to judge a customer.",
    "Customers with little history are pulled toward the organization's overall late rate.",
  ];
  const labels = invoices.map((i) => labelOf(i, today)).filter((l): l is Label => !!l);
  const byId = new Map(invoices.map((i) => [i.id, i]));
  const byCustomer = new Map<string, Label[]>();
  for (const l of labels) {
    const k = byId.get(l.id)!.customerKey;
    byCustomer.set(k, [...(byCustomer.get(k) ?? []), l]);
  }
  // Organization late rate over outcomes decided strictly before a date: binary search over outcomes sorted by
  // decision day with a prefix count of lates (O(log n) per invoice instead of a full scan).
  const decided = labels.map((l) => ({ d: day(l.decidedOn), late: l.late ? 1 : 0 })).sort((a, b) => a.d - b.d);
  const lateUpTo = decided.reduce<number[]>((acc, x) => (acc.push((acc.at(-1) ?? 0) + x.late), acc), []);
  const rateBefore = (date: string) => {
    const t = day(date);
    let lo = 0, hi = decided.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (decided[mid].d < t) lo = mid + 1; else hi = mid; }
    // Neutral prior until outcomes exist; never peek at outcomes decided on or after `date`.
    return lo ? lateUpTo[lo - 1] / lo : NEUTRAL_RATE;
  };
  const vec = (inv: HistoryInvoice) => {
    const f = featuresFor(inv, byCustomer, rateBefore(inv.issueDate));
    return { f, x: FEATURES.map((k) => f[k]) };
  };

  // Training rows ordered by issue date, so the holdout is the most recent quarter.
  const train = labels
    .map((l) => ({ l, inv: byId.get(l.id)! }))
    .sort((a, b) => day(a.inv.issueDate) - day(b.inv.issueDate) || a.inv.id.localeCompare(b.inv.id))
    .map(({ l, inv }) => ({ ...vec(inv), y: l.late ? 1 : 0 }));
  const targets = invoices.filter((i) => i.open && i.dueDate && day(today) <= day(i.dueDate));
  const lateShare = train.length ? train.reduce((s, r) => s + r.y, 0) / train.length : null;

  const baselineScore = (f: Record<FeatureName, number>) => f.customerLateRate;
  const explainBaseline = (f: Record<FeatureName, number>, p: number) =>
    f.logHistory === 0 ? ["no earlier invoices from this customer have been settled; using the business's overall late rate"] : [p >= (lateShare ?? 0.3) ? REASON.customerLateRate[0] : REASON.customerLateRate[1]];

  const pos = train.filter((r) => r.y === 1).length, neg = train.length - pos;
  const enough = train.length >= MIN_TRAIN && pos >= MIN_CLASS && neg >= MIN_CLASS;
  if (!enough) {
    return {
      method: "customer_history", trainedOn: train.length, lateShare, holdout: null, limitations,
      selectionReason: `Only ${train.length} invoices with a known outcome (${pos} late, ${neg} on time); at least ${MIN_TRAIN} with ${MIN_CLASS} of each are needed to fit a model, so each customer's smoothed past late rate is used.`,
      scored: targets.map((t) => { const { f } = vec(t); const p = baselineScore(f); return { id: t.id, probability: round(p), band: band(p), reasons: explainBaseline(f, p) }; }),
    };
  }

  const cut = Math.floor(train.length * 0.75);
  const fitPart = train.slice(0, cut), hold = train.slice(cut);
  const m = fitLogit(fitPart.map((r) => r.x), fitPart.map((r) => r.y));
  const yH = hold.map((r) => r.y);
  const pM = hold.map((r) => predictLogit(m, r.x)), pB = hold.map((r) => baselineScore(r.f));
  const llM = logLoss(pM, yH), llB = logLoss(pB, yH);
  const useModel = llM < llB;
  const holdout = { n: hold.length, logLoss: round(llM, 4), baselineLogLoss: round(llB, 4), auc: auc(pM, yH) == null ? null : round(auc(pM, yH)!, 3) };

  if (!useModel) {
    return {
      method: "customer_history", trainedOn: train.length, lateShare, holdout, limitations,
      selectionReason: `Logistic regression did not beat the customer-history baseline on the ${hold.length} most recent invoices (log-loss ${holdout.logLoss} vs ${holdout.baselineLogLoss}), so the baseline is used.`,
      scored: targets.map((t) => { const { f } = vec(t); const p = baselineScore(f); return { id: t.id, probability: round(p), band: band(p), reasons: explainBaseline(f, p) }; }),
    };
  }
  const final = fitLogit(train.map((r) => r.x), train.map((r) => r.y));
  return {
    method: "logistic_regression", trainedOn: train.length, lateShare, holdout, limitations,
    selectionReason: `Logistic regression beat the customer-history baseline on the ${hold.length} most recent invoices (log-loss ${holdout.logLoss} vs ${holdout.baselineLogLoss}${holdout.auc != null ? `, AUC ${holdout.auc}` : ""}); refitted on all ${train.length}.`,
    scored: targets.map((t) => {
      const { x } = vec(t);
      const p = predictLogit(final, x);
      // Contribution of each feature relative to an average invoice of this business (standardised value × weight).
      const contrib = FEATURES.map((k, j) => ({ k, z: (x[j] - final.mean[j]) / final.scale[j], c: ((x[j] - final.mean[j]) / final.scale[j]) * final.weights[j] }))
        .filter((c) => Math.abs(c.c) > 0.15)
        .sort((a, b) => Math.abs(b.c) - Math.abs(a.c))
        .slice(0, 2);
      const reasons = contrib.map(({ k, z, c }) => `${REASON[k][z > 0 ? 0 : 1]} (${c > 0 ? "raises" : "lowers"} the risk)`);
      return { id: t.id, probability: round(p), band: band(p), reasons: reasons.length ? reasons : ["no single factor stands out"] };
    }),
  };
}
const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
