/**
 * Money story (design spec, the signature component): one bill's path from paper to tax return.
 *   Uploaded or created → Confirmed → Shared with buyer → Paid → Matched with bank → In the GST return
 * Pure: built from facts the server already holds. It never claims more than the facts show. A GST step is
 * "in the draft" once the month has closed; AccuLedger never files, so the story never says "filed".
 */
export type StepState = "done" | "current" | "todo" | "skipped" | "problem";
export type StepAction = { label: string; kind: "record_payment" | "share" | "send_link" | "review_match" | "open"; href?: string };
export type StoryStep = { id: "start" | "confirmed" | "shared" | "paid" | "bank" | "gst"; title: string; state: StepState; date: string | null; detail: string; action?: StepAction };

export type StoryInput = {
  today: string; // YYYY-MM-DD, business time zone
  invoice: { id: string; kind: "SALES" | "PURCHASE"; status: string; issueDate: string; dueDate: string | null; createdAt: string; source: string; totalPaise: bigint; paidPaise: bigint; creditedPaise: bigint; buyerGstin: string | null };
  document: { uploadedAt: string; fileName: string } | null;
  shared: { status: string; sharedAt: string; acceptedAt: string | null } | null | undefined; // undefined = not visible to this person
  payments: { id: string; amountPaise: bigint; at: string | null; status: string; reversed: boolean }[] | null; // null = not visible
  bank: { matched: { paymentId: string; date: string }[]; suggested: number } | null; // null = not visible
  can: { recordPayment: boolean; share: boolean };
  /** Phase 3: the latest bill link sent to the buyer (no account needed), if any. */
  link?: { sentAt: string; viewedAt: string | null; response: "ACCEPTED" | "PROBLEM" | null; respondedAt: string | null } | null;
};

const SETTLED = new Set(["CAPTURED", "MANUALLY_RECORDED"]);
const day = (iso: string | null | undefined) => (iso ? iso.slice(0, 10) : null);
/** "2026-11-30" → "30 Nov 2026" (dates are calendar days; no time zone involved). */
export function niceDate(iso: string): string { const [y, m, d] = iso.split("-").map(Number); return `${d} ${MONTHS[m - 1].slice(0, 3)} ${y}`; }
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The return period a bill belongs to, and its usual due date for monthly filers (GSTR-1: 11th, GSTR-3B: 20th of next month). */
export function gstPeriodOf(issueDate: string, kind: "SALES" | "PURCHASE") {
  const y = Number(issueDate.slice(0, 4)), m = Number(issueDate.slice(5, 7));
  const ny = m === 12 ? y + 1 : y, nm = m === 12 ? 1 : m + 1;
  const dueDay = kind === "SALES" ? 11 : 20;
  return {
    period: `${y}-${String(m).padStart(2, "0")}`,
    label: `${MONTHS[m - 1]} ${y}`,
    form: kind === "SALES" ? "GSTR-1" : "GSTR-3B",
    closesOn: `${ny}-${String(nm).padStart(2, "0")}-01`,
    dueOn: `${ny}-${String(nm).padStart(2, "0")}-${dueDay}`,
  };
}

export function buildMoneyStory(s: StoryInput): StoryStep[] {
  const v = s.invoice, sale = v.kind === "SALES";
  const cancelled = v.status === "CANCELLED" || v.status === "VOID";
  const draft = v.status === "DRAFT";
  const steps: StoryStep[] = [];

  // 1. Uploaded or created
  steps.push(s.document
    ? { id: "start", title: "Uploaded", state: "done", date: day(s.document.uploadedAt), detail: `From ${s.document.fileName}` }
    : { id: "start", title: "Created", state: "done", date: day(v.createdAt), detail: v.source === "OCR" ? "Read from a bill" : "Entered by hand" });

  // 2. Confirmed
  steps.push(draft
    ? { id: "confirmed", title: "Confirmed", state: "current", date: null, detail: "Still a draft. Nothing is in your books yet." }
    : { id: "confirmed", title: "Confirmed", state: "done", date: day(v.createdAt), detail: "In your books" });

  // 3. Shared with buyer (sales to a business) / Shared by seller (purchases)
  if (s.shared === undefined) steps.push({ id: "shared", title: sale ? "Shared with buyer" : "From the seller", state: "skipped", date: null, detail: "You can't see sharing details." });
  else if (s.shared) {
    const st = s.shared.status;
    steps.push(st === "ACCEPTED"
      ? { id: "shared", title: sale ? "Buyer accepted" : "You accepted", state: "done", date: day(s.shared.acceptedAt ?? s.shared.sharedAt), detail: sale ? "The buyer agrees with this bill" : "You agreed with the seller's bill" }
      : st === "DISPUTED"
        ? { id: "shared", title: sale ? "Buyer raised a problem" : "You raised a problem", state: "problem", date: day(s.shared.sharedAt), detail: "Open the problem to settle it", action: { label: "See the problem", kind: "open", href: "/disputes" } }
        : st === "CANCELLED"
          ? { id: "shared", title: "Sharing cancelled", state: "skipped", date: day(s.shared.sharedAt), detail: "This bill is no longer shared" }
          : { id: "shared", title: sale ? "Shared with buyer" : "Shared by seller", state: "current", date: day(s.shared.sharedAt), detail: sale ? "Waiting for the buyer to accept" : "Waiting for you to accept" });
  } else if (sale && s.link && !cancelled && !draft) {
    const l = s.link;
    steps.push(l.response === "ACCEPTED"
      ? { id: "shared", title: "Buyer said it's right", state: "done", date: day(l.respondedAt), detail: "On the link you sent. Nothing in your books changed." }
      : l.response === "PROBLEM"
        ? { id: "shared", title: "Buyer says something's wrong", state: "problem", date: day(l.respondedAt), detail: "Read their note and decide what to do", action: { label: "Read the note", kind: "open", href: "#bill-link" } }
        : l.viewedAt
          ? { id: "shared", title: "Buyer opened the bill", state: "current", date: day(l.viewedAt), detail: "Waiting for their answer" }
          : { id: "shared", title: "Link sent to buyer", state: "current", date: day(l.sentAt), detail: "Not opened yet" });
  } else if (sale && v.buyerGstin && !cancelled && !draft) {
    steps.push({ id: "shared", title: "Shared with buyer", state: "todo", date: null, detail: "Not shared yet. The buyer can accept it on AccuLedger or from a link.", action: s.can.share ? { label: "Share with buyer", kind: "share" } : undefined });
  } else if (sale && !cancelled && !draft) {
    steps.push({ id: "shared", title: "Sent to buyer", state: "todo", date: null, detail: "Send a link the buyer can open without an account", action: s.can.share ? { label: "Send a link", kind: "send_link", href: "#bill-link" } : undefined });
  } else {
    steps.push({ id: "shared", title: sale ? "Shared with buyer" : "From the seller", state: "skipped", date: null, detail: sale ? (v.buyerGstin ? "Not shared" : "Buyer has no GSTIN, so there is no one to share with") : "Entered by you, not shared by the seller" });
  }

  // 4. Paid
  const open = v.totalPaise - v.paidPaise - v.creditedPaise;
  const live = (s.payments ?? []).filter((p) => SETTLED.has(p.status) && !p.reversed);
  const lastPaid = live.map((p) => day(p.at)).filter(Boolean).sort().at(-1) ?? null;
  const overdue = !!v.dueDate && v.dueDate < s.today && open > 0n && !cancelled;
  const money = (p: bigint) => `₹${(Number(p) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  const pay = s.can.recordPayment && !cancelled && !draft && open > 0n ? { label: sale ? "Record payment" : "Record what you paid", kind: "record_payment" as const } : undefined;
  if (cancelled) steps.push({ id: "paid", title: "Cancelled", state: "skipped", date: null, detail: "This bill was cancelled" });
  else if (open <= 0n && v.totalPaise > 0n) steps.push({ id: "paid", title: "Paid", state: "done", date: lastPaid, detail: v.creditedPaise > 0n ? `Paid ${money(v.paidPaise)}, credit note ${money(v.creditedPaise)}` : `${money(v.paidPaise)} in full` });
  else if (v.paidPaise > 0n) steps.push({ id: "paid", title: "Part paid", state: overdue ? "problem" : "current", date: lastPaid, detail: `${money(open)} still ${sale ? "to collect" : "to pay"}${overdue ? `, overdue since ${niceDate(v.dueDate!)}` : v.dueDate ? `, due ${niceDate(v.dueDate)}` : ""}`, action: pay });
  else steps.push({ id: "paid", title: sale ? "Paid" : "You paid", state: draft ? "todo" : overdue ? "problem" : "current", date: null, detail: draft ? "After it is confirmed" : overdue ? `Overdue since ${niceDate(v.dueDate!)}` : v.dueDate ? `Due ${niceDate(v.dueDate)}` : "No due date", action: pay });

  // 5. Matched with bank
  if (s.bank === null || s.payments === null) steps.push({ id: "bank", title: "Matched with bank", state: "skipped", date: null, detail: "You can't see bank details." });
  else if (cancelled || !live.length) {
    steps.push(s.bank.suggested > 0 && !cancelled
      ? { id: "bank", title: "Matched with bank", state: "current", date: null, detail: `A bank entry looks like this ${sale ? "payment" : "bill's payment"}. Check it before it counts.`, action: { label: "Check the bank entry", kind: "review_match", href: "/payments/bank-statement" } }
      : { id: "bank", title: "Matched with bank", state: cancelled ? "skipped" : "todo", date: null, detail: cancelled ? "—" : "After a payment is recorded" });
  } else {
    const ids = new Set(s.bank.matched.map((m) => m.paymentId));
    const unmatched = live.filter((p) => !ids.has(p.id)).length;
    const last = s.bank.matched.map((m) => m.date).sort().at(-1) ?? null;
    steps.push(unmatched === 0
      ? { id: "bank", title: "Matched with bank", state: "done", date: last, detail: live.length === 1 ? "The payment is in your passbook" : `All ${live.length} payments are in your passbook` }
      : { id: "bank", title: "Matched with bank", state: "current", date: last, detail: `${unmatched} of ${live.length} payment${live.length === 1 ? "" : "s"} not found in your passbook yet`, action: { label: "Open passbook check", kind: "review_match", href: "/payments/bank-statement" } });
  }

  // 6. GST return
  const g = gstPeriodOf(v.issueDate, v.kind);
  if (cancelled || draft) steps.push({ id: "gst", title: `In ${g.form}`, state: "skipped", date: null, detail: cancelled ? "Cancelled bills are left out" : "After it is confirmed" });
  else if (s.today >= g.closesOn) steps.push({ id: "gst", title: `In ${g.form} draft`, state: "done", date: null, detail: `${g.label} return. You file it yourself${s.today <= g.dueOn ? ` by ${niceDate(g.dueOn)}` : ""}.`, action: { label: "See the draft", kind: "open", href: `/gst-reports/returns?period=${g.period}` } });
  else steps.push({ id: "gst", title: `In ${g.form}`, state: "todo", date: null, detail: `Goes in the ${g.label} return, due ${niceDate(g.dueOn)}` });

  return steps;
}

/** The single step that most needs the person, if any: a problem first, then the earliest current step with an action. */
export function nextStep(steps: StoryStep[]): StoryStep | null {
  return steps.find((x) => x.state === "problem") ?? steps.find((x) => x.state === "current" && x.action) ?? null;
}
