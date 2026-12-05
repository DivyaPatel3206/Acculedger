import { describe, expect, it } from "vitest";
import { buildMoneyStory, gstPeriodOf, nextStep, type StoryInput } from "../money-story";

const base = (o: Partial<StoryInput> = {}, inv: Partial<StoryInput["invoice"]> = {}): StoryInput => ({
  today: "2026-12-04",
  invoice: { id: "i", kind: "SALES", status: "ISSUED", issueDate: "2026-11-20", dueDate: "2026-12-20", createdAt: "2026-11-20T10:00:00Z", source: "MANUAL", totalPaise: 1_18_000_00n, paidPaise: 0n, creditedPaise: 0n, buyerGstin: "24ABCFS4321K1Z5", ...inv },
  document: null, shared: null, payments: [], bank: { matched: [], suggested: 0 }, can: { recordPayment: true, share: true }, ...o,
});
const by = (s: ReturnType<typeof buildMoneyStory>, id: string) => s.find((x) => x.id === id)!;

describe("money story", () => {
  it("an unpaid, unshared sale: share and payment are the next steps", () => {
    const s = buildMoneyStory(base());
    expect(s.map((x) => x.id)).toEqual(["start", "confirmed", "shared", "paid", "bank", "gst"]);
    expect(by(s, "shared").action?.kind).toBe("share");
    expect(by(s, "paid").state).toBe("current");
    expect(by(s, "paid").action?.kind).toBe("record_payment");
    expect(by(s, "gst").state).toBe("done");
    expect(by(s, "gst").title).toBe("In GSTR-1 draft");
    expect(by(s, "gst").detail).toContain("by 11 Dec 2026");
  });
  it("paid and matched: every step done, nothing to do", () => {
    const s = buildMoneyStory(base({ shared: { status: "ACCEPTED", sharedAt: "2026-11-20", acceptedAt: "2026-11-21" }, payments: [{ id: "p", amountPaise: 1_18_000_00n, at: "2026-11-30T05:00:00Z", status: "CAPTURED", reversed: false }], bank: { matched: [{ paymentId: "p", date: "2026-12-01" }], suggested: 0 } }, { status: "PAID", paidPaise: 1_18_000_00n }));
    expect(s.every((x) => x.state === "done")).toBe(true);
    expect(by(s, "paid").date).toBe("2026-11-30");
    expect(nextStep(s)).toBe(null);
  });
  it("overdue is a problem and comes first", () => {
    const s = buildMoneyStory(base({}, { dueDate: "2026-11-30" }));
    expect(by(s, "paid").state).toBe("problem");
    expect(nextStep(s)?.id).toBe("paid");
  });
  it("a reversed payment does not count, and a found bank entry asks to be checked", () => {
    const s = buildMoneyStory(base({ payments: [{ id: "p", amountPaise: 5n, at: null, status: "CAPTURED", reversed: true }], bank: { matched: [], suggested: 1 } }));
    expect(by(s, "bank").action?.kind).toBe("review_match");
  });
  it("paid but not yet in the passbook", () => {
    const s = buildMoneyStory(base({ payments: [{ id: "p", amountPaise: 1n, at: "2026-12-01", status: "MANUALLY_RECORDED", reversed: false }] }, { status: "PAID", paidPaise: 1_18_000_00n }));
    expect(by(s, "bank").state).toBe("current");
    expect(by(s, "bank").detail).toContain("1 of 1 payment not found");
  });
  it("never says more than the person may see", () => {
    const s = buildMoneyStory(base({ payments: null, bank: null, shared: undefined, can: { recordPayment: false, share: false } }));
    expect(by(s, "bank").state).toBe("skipped");
    expect(by(s, "shared").state).toBe("skipped");
    expect(by(s, "paid").action).toBe(undefined);
  });
  it("cancelled and draft bills stay out of the return", () => {
    expect(by(buildMoneyStory(base({}, { status: "CANCELLED" })), "gst").state).toBe("skipped");
    const d = buildMoneyStory(base({}, { status: "DRAFT" }));
    expect(by(d, "confirmed").state).toBe("current");
    expect(by(d, "gst").state).toBe("skipped");
  });
  it("a purchase this month goes in next month's GSTR-3B", () => {
    const s = buildMoneyStory(base({}, { kind: "PURCHASE", issueDate: "2026-12-02", buyerGstin: null }));
    expect(by(s, "gst").state).toBe("todo");
    expect(by(s, "gst").detail).toBe("Goes in the December 2026 return, due 20 Jan 2027");
    expect(gstPeriodOf("2026-12-02", "SALES").dueOn).toBe("2027-01-11");
  });
  it("a bill link tells the story when the buyer is not on AccuLedger", () => {
    const sent = buildMoneyStory(base({ link: { sentAt: "2026-11-21T10:00:00Z", viewedAt: null, response: null, respondedAt: null } }, { buyerGstin: null }));
    expect(by(sent, "shared")).toMatchObject({ title: "Link sent to buyer", state: "current", date: "2026-11-21" });
    const ok = buildMoneyStory(base({ link: { sentAt: "2026-11-21", viewedAt: "2026-11-21", response: "ACCEPTED", respondedAt: "2026-11-22" } }));
    expect(by(ok, "shared").state).toBe("done");
    const bad = buildMoneyStory(base({ link: { sentAt: "2026-11-21", viewedAt: "2026-11-21", response: "PROBLEM", respondedAt: "2026-11-22" } }));
    expect(nextStep(bad)?.id).toBe("shared");
    const none = buildMoneyStory(base({}, { buyerGstin: null }));
    expect(by(none, "shared").action?.kind).toBe("send_link");
  });
  it("a disputed share is a problem", () => {
    const s = buildMoneyStory(base({ shared: { status: "DISPUTED", sharedAt: "2026-11-20", acceptedAt: null } }));
    expect(nextStep(s)?.id).toBe("shared");
  });
});
