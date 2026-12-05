/** Settings (design spec): automation rules shown as plain sentences. Pure. */
export type AutoInput = {
  autoConfirmEnabled: boolean; autoConfirmMaxPaise: bigint; autoConfirmMinConfidence: number;
  autoAcceptShared: boolean; autoAcceptMaxPaise: bigint; autoAcceptMinHistory: number;
  inboxEnabled: boolean;
  reminders: { enabled: boolean; daysBefore: number[]; onDueDate: boolean; overdueEveryDays: number; whatsappEnabled: boolean } | null;
  bankConnected: boolean;
};
export type AutoSentence = { on: boolean; text: string; href: string };

const rupees = (p: bigint) => `₹${(Number(p) / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
const list = (xs: string[]) => (xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

export function automationSentences(a: AutoInput): AutoSentence[] {
  const out: AutoSentence[] = [
    a.autoConfirmEnabled
      ? { on: true, href: "#auto", text: `Uploaded bills up to ${rupees(a.autoConfirmMaxPaise)} from parties you have confirmed before are confirmed for you, when nothing looks wrong and the reading is at least ${Math.round(a.autoConfirmMinConfidence * 100)}% sure.` }
      : { on: false, href: "#auto", text: "Every uploaded bill waits for you to check and confirm it." },
    a.autoAcceptShared
      ? { on: true, href: "#auto", text: `Bills shared by suppliers up to ${rupees(a.autoAcceptMaxPaise)} are accepted for you, if you have accepted at least ${a.autoAcceptMinHistory} of theirs before and none was disputed in 180 days.` }
      : { on: false, href: "#auto", text: "You accept each bill a supplier shares with you yourself." },
    a.inboxEnabled
      ? { on: true, href: "#auto", text: "Bills emailed to your private AccuLedger address are uploaded and read for you." }
      : { on: false, href: "#auto", text: "Bills sent by email are not collected." },
    a.bankConnected
      ? { on: true, href: "/payments/bank-statement", text: "Bank entries arrive every day, and exact matches with your books are linked for you. You can undo any of them." }
      : { on: false, href: "/payments/bank-statement", text: "Your bank is not connected, so entries come only from files you import." },
  ];
  if (a.reminders) {
    const r = a.reminders, when = [
      ...[...r.daysBefore].sort((x, y) => y - x).map((d) => `${d} day${d === 1 ? "" : "s"} before`),
      ...(r.onDueDate ? ["on the due date"] : []),
      ...(r.overdueEveryDays > 0 ? [`every ${r.overdueEveryDays} days once overdue`] : []),
    ];
    out.push(r.enabled
      ? { on: true, href: "/payments/reminders", text: `Customers are reminded ${list(when) || "on your schedule"}${r.whatsappEnabled ? ", by email and WhatsApp where they agreed" : " by email"}.` }
      : { on: false, href: "/payments/reminders", text: "Customers are not reminded automatically." });
  }
  return out;
}
