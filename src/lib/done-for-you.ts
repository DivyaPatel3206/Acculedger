/**
 * "Done for you" (design spec): what the automation did, each line a chip, with Undo where it applies.
 * Pure: turns facts into plain lines. It only reports what the records show happened.
 */
export type DoneBill = { id: string; kind: "SALES" | "PURCHASE"; number: string; party: string | null; totalPaise: bigint; status: string };
export type DoneEvent =
  | { type: "confirmed"; at: string; bill: DoneBill }
  | { type: "matched"; at: string; bill: DoneBill | null; lineId: string; amountPaise: bigint; narration: string; canUndo: boolean }
  | { type: "reminded"; at: string; bill: DoneBill; channel: string; kind: string | null }
  | { type: "accepted"; at: string; bill: DoneBill | null; number: string; supplier: string | null }
  | { type: "fetched"; at: string; lines: number; matched: number };

export type DoneLine = { key: string; at: string; text: string; href: string; bill: DoneBill | null; undoLineId: string | null };

const rupees = (p: bigint) => `₹${(Number(p) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const reminderWhen = (k: string | null) => (!k ? "" : k === "DUE" ? " on its due date" : k.startsWith("BEFORE_") ? ` ${k.slice(7)} day${k.slice(7) === "1" ? "" : "s"} before it is due` : k.startsWith("OVERDUE") ? " because it is overdue" : "");

export function doneLines(events: DoneEvent[], limit = 6): DoneLine[] {
  return [...events].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0)).slice(0, limit).map((e, i): DoneLine => {
    switch (e.type) {
      case "confirmed":
        return { key: `c${e.bill.id}`, at: e.at, bill: e.bill, undoLineId: null, href: `/passport/${e.bill.id}`, text: `Confirmed bill ${e.bill.number} ${e.bill.kind === "SALES" ? "to" : "from"} ${e.bill.party ?? "a known party"}. It met your auto-confirm rules.` };
      case "matched":
        return { key: `m${e.lineId}`, at: e.at, bill: e.bill, undoLineId: e.canUndo ? e.lineId : null, href: e.bill ? `/passport/${e.bill.id}` : "/payments/bank-statement", text: `Matched a bank entry of ${rupees(e.amountPaise < 0n ? -e.amountPaise : e.amountPaise)} with ${e.bill ? `bill ${e.bill.number}` : "a payment"}.` };
      case "reminded":
        return { key: `r${e.bill.id}${i}`, at: e.at, bill: e.bill, undoLineId: null, href: `/passport/${e.bill.id}`, text: `Reminded ${e.bill.party ?? "the customer"}${e.channel.includes("WHATSAPP") ? " on WhatsApp" : e.channel.includes("EMAIL") ? " by email" : ""} about bill ${e.bill.number}${reminderWhen(e.kind) ? `,${reminderWhen(e.kind)}` : ""}.` };
      case "accepted":
        return { key: `a${e.number}`, at: e.at, bill: e.bill, undoLineId: null, href: e.bill ? `/passport/${e.bill.id}` : "/purchases", text: `Accepted bill ${e.number} from ${e.supplier ?? "a trusted supplier"}. It met your auto-accept rule.` };
      case "fetched":
        return { key: `f${e.at}`, at: e.at, bill: null, undoLineId: null, href: "/payments/bank-statement", text: `Fetched ${e.lines} new bank entr${e.lines === 1 ? "y" : "ies"}${e.matched ? ` and matched ${e.matched} with your books` : ""}.` };
    }
  });
}
