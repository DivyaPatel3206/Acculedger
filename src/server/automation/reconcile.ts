/**
 * Passbook reconciliation (Day 9). Pure. Checks each bank (passbook) entry against the payments already recorded in
 * AccuLedger's books, the way an accountant prepares a bank reconciliation statement.
 *
 * A bank entry and a recorded payment are the same money when:
 *  • same direction (money in ↔ received payment, money out ↔ payment made) and exactly the same amount;
 *  • the bank date is within `windowDays` of the recorded date (cheques: up to `chequeDays` after, because clearing
 *    takes time; never more than 2 days before);
 *  • exactly one payment fits. When several fit, the one whose reference, cheque number or invoice number appears in
 *    the narration wins; if that still leaves more than one, the entry is left for a person (never guessed).
 * Each payment is used once. The outcome only links records: it never creates, changes or deletes a payment.
 */
export type BankEntry = { id: string; txnDate: string; amountPaise: number; description: string; reference: string | null };
export type BookPayment = { id: string; direction: "IN" | "OUT"; amountPaise: number; date: string; method: string; reference: string | null; invoiceNumber: string | null };
export type Pair = { lineId: string; paymentId: string; reason: string };
export type ReconcileResult = { pairs: Pair[]; ambiguous: string[] };

const day = (s: string) => Date.parse(`${s.slice(0, 10)}T00:00:00Z`) / 86_400_000;
const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

export function reconcile(lines: readonly BankEntry[], payments: readonly BookPayment[], opts: { windowDays?: number; chequeDays?: number } = {}): ReconcileResult {
  const win = opts.windowDays ?? 3, chq = opts.chequeDays ?? 10;
  const used = new Set<string>(), pairs: Pair[] = [], ambiguous: string[] = [];
  const sorted = [...lines].sort((a, b) => a.txnDate.localeCompare(b.txnDate) || a.id.localeCompare(b.id));
  for (const l of sorted) {
    const dir = l.amountPaise > 0 ? "IN" : "OUT", amt = Math.abs(l.amountPaise), text = norm(`${l.description} ${l.reference ?? ""}`);
    const fits = payments.filter((p) => {
      if (used.has(p.id) || p.direction !== dir || p.amountPaise !== amt) return false;
      const d = day(l.txnDate) - day(p.date); // bank date minus book date
      return d >= -2 && d <= (p.method === "CHEQUE" ? chq : win);
    });
    if (!fits.length) continue;
    const named = (p: BookPayment) => [p.reference, p.invoiceNumber].some((r) => !!r && norm(r).length >= 4 && text.includes(norm(r)));
    const pick = fits.length === 1 ? fits : fits.filter(named);
    if (pick.length !== 1) { ambiguous.push(l.id); continue; }
    const p = pick[0], gap = Math.round(day(l.txnDate) - day(p.date));
    used.add(p.id);
    pairs.push({ lineId: l.id, paymentId: p.id, reason: [`same amount${gap ? `, ${Math.abs(gap)} day${Math.abs(gap) === 1 ? "" : "s"} ${gap > 0 ? "later" : "earlier"} in the bank` : ", same day"}`, named(p) ? "reference in narration" : null].filter(Boolean).join("; ") });
  }
  return { pairs, ambiguous };
}

/** Recorded non-cash payments in the statement's period that the bank has not shown yet (older than `graceDays`). */
export function booksOnly(payments: readonly BookPayment[], linked: ReadonlySet<string>, period: { from: string; to: string }, graceDays = 3) {
  const to = day(period.to) - graceDays, from = day(period.from);
  return payments.filter((p) => p.method !== "CASH" && !linked.has(p.id) && day(p.date) >= from && day(p.date) <= to);
}
