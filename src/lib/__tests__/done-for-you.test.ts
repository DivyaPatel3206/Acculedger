import { describe, expect, it } from "vitest";
import { doneLines } from "../done-for-you";

const bill = { id: "b1", kind: "SALES" as const, number: "SL/118", party: "Asha Retail", totalPaise: 1_18_000_00n, status: "ISSUED" };
describe("done for you", () => {
  it("newest first, plain words, undo only on automatic bank matches", () => {
    const l = doneLines([
      { type: "confirmed", at: "2026-12-01T05:00:00Z", bill },
      { type: "matched", at: "2026-12-03T05:00:00Z", bill, lineId: "L1", amountPaise: 1_18_000_00n, narration: "UPI", canUndo: true },
      { type: "reminded", at: "2026-12-02T05:00:00Z", bill, channel: "WHATSAPP", kind: "BEFORE_3" },
      { type: "fetched", at: "2026-12-04T01:00:00Z", lines: 1, matched: 0 },
    ]);
    expect(l.map((x) => x.key[0])).toEqual(["f", "m", "r", "c"]);
    expect(l[1].text).toBe("Matched a bank entry of ₹1,18,000 with bill SL/118.");
    expect(l[1].undoLineId).toBe("L1");
    expect(l[2].text).toBe("Reminded Asha Retail on WhatsApp about bill SL/118, 3 days before it is due.");
    expect(l[3].undoLineId).toBe(null);
    expect(l[0].text).toBe("Fetched 1 new bank entry.");
  });
  it("no undo without permission, and a limit", () => {
    const many = Array.from({ length: 9 }, (_, i) => ({ type: "matched" as const, at: `2026-12-0${i + 1}`, bill: null, lineId: `L${i}`, amountPaise: -500n, narration: "", canUndo: false }));
    const l = doneLines(many);
    expect(l.length).toBe(6);
    expect(l.every((x) => x.undoLineId === null)).toBe(true);
    expect(l[0].text).toBe("Matched a bank entry of ₹5 with a payment.");
  });
});
