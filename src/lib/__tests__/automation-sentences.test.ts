import { describe, expect, it } from "vitest";
import { automationSentences } from "../automation-sentences";

const base = { autoConfirmEnabled: false, autoConfirmMaxPaise: 25_000_00n, autoConfirmMinConfidence: 0.9, autoAcceptShared: false, autoAcceptMaxPaise: 1_00_000_00n, autoAcceptMinHistory: 3, inboxEnabled: false, reminders: null, bankConnected: false };
describe("automation sentences", () => {
  it("says plainly what is off", () => {
    const s = automationSentences(base);
    expect(s.every((x) => !x.on)).toBe(true);
    expect(s[0].text).toBe("Every uploaded bill waits for you to check and confirm it.");
    expect(s.length).toBe(4);
  });
  it("and what is on, with the limits", () => {
    const s = automationSentences({ ...base, autoConfirmEnabled: true, autoAcceptShared: true, bankConnected: true, reminders: { enabled: true, daysBefore: [1, 3], onDueDate: true, overdueEveryDays: 7, whatsappEnabled: true } });
    expect(s[0].text).toBe("Uploaded bills up to ₹25,000 from parties you have confirmed before are confirmed for you, when nothing looks wrong and the reading is at least 90% sure.");
    expect(s[1].text).toContain("up to ₹1,00,000");
    expect(s[4].text).toBe("Customers are reminded 3 days before, 1 day before, on the due date and every 7 days once overdue, by email and WhatsApp where they agreed.");
  });
});
