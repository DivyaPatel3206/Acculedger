import { describe, expect, it } from "vitest";
import { aaToLines } from "../aa-types";
import { mockAggregator, normaliseConsent, parseSetuSession, setuAggregator } from "../account-aggregator";

describe("Account Aggregator mapping", () => {
  it("maps ReBIT deposit transactions to statement lines (credit +, debit −) and drops unusable rows", () => {
    expect(aaToLines([
      { txnId: "T1", type: "CREDIT", amount: "1,18,000.00", currentBalance: "518000.5", valueDate: "2026-11-02", narration: "NEFT  CR ASHA", reference: "N123" },
      { txnId: "T2", type: "DEBIT", amount: 236, transactionTimestamp: "2026-11-03T10:00:00+05:30", narration: "" },
      { txnId: "T3", type: "OPENING", amount: "1", valueDate: "2026-11-01" },
      { type: "CREDIT", amount: "5", valueDate: "2026-11-01" },
      { txnId: "T5", type: "CREDIT", amount: "abc", valueDate: "2026-11-01" },
    ])).toEqual([
      { externalId: "T1", txnDate: "2026-11-02", amountPaise: 11800000, description: "NEFT CR ASHA", reference: "N123", balancePaise: 51800050 },
      { externalId: "T2", txnDate: "2026-11-03", amountPaise: -23600, description: "DEBIT", reference: null, balancePaise: null },
    ]);
  });
  it("reads Setu's session body, including the decryptedFI form", () => {
    const r = parseSetuSession({ status: "COMPLETED", fips: [{ fipID: "HDFC-FIP", accounts: [
      { maskedAccNumber: "XXXXXX4373", data: { account: { transactions: { transaction: [{ txnId: "A", type: "CREDIT", amount: "10", valueDate: "2026-11-02" }] } } } },
      { maskedAccNumber: "XXXXXX9999", decryptedFI: { account: { transactions: { transaction: [{ txnId: "B", type: "DEBIT", amount: "5", valueDate: "2026-11-03" }] } } } },
    ] }] });
    expect(r.status).toBe("COMPLETED");
    expect(r.accounts.map((a) => [a.maskedAccount, a.fipId, a.lines.map((l) => l.amountPaise)])).toEqual([["XXXXXX4373", "HDFC-FIP", [1000]], ["XXXXXX9999", "HDFC-FIP", [-500]]]);
    expect(parseSetuSession({ status: "PENDING" })).toEqual({ status: "PENDING", accounts: [] });
    expect(normaliseConsent("ACTIVE")).toBe("ACTIVE"); expect(normaliseConsent("whatever")).toBe("PENDING");
  });
});

describe("Setu adapter (stubbed HTTP, no network)", () => {
  it("sends the documented requests with the token and product instance", async () => {
    const calls: { method: string; url: string; body: unknown; auth: string; inst: string }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const h = init.headers as Record<string, string>;
      calls.push({ method: init.method!, url, body: init.body ? JSON.parse(String(init.body)) : null, auth: h.authorization, inst: h["x-product-instance-id"] });
      if (url.endsWith("/consents")) return new Response(JSON.stringify({ id: "c1", url: "https://aa.example/approve", status: "PENDING" }));
      if (url.includes("/consents/c1")) return new Response(JSON.stringify({ status: "ACTIVE" }));
      if (url.endsWith("/sessions")) return new Response(JSON.stringify({ id: "s1", status: "PENDING" }));
      return new Response(JSON.stringify({ status: "COMPLETED", fips: [] }));
    }) as unknown as typeof fetch;
    const p = setuAggregator({ baseUrl: "https://fiu-sandbox.setu.co/", token: "tok", productInstanceId: "inst", timeoutMs: 1000, fetchImpl });
    const from = new Date("2026-06-01T00:00:00Z"), to = new Date("2026-12-01T00:00:00Z");
    expect(await p.createConsent({ orgId: "o", mobile: "9876543210", from, to, redirectUrl: "https://app/x" })).toEqual({ consentId: "c1", url: "https://aa.example/approve" });
    expect((await p.consentStatus("c1")).status).toBe("ACTIVE");
    expect(await p.createSession("c1", from, to)).toEqual({ sessionId: "s1" });
    expect((await p.fetchSession("s1")).status).toBe("COMPLETED");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST https://fiu-sandbox.setu.co/consents", "GET https://fiu-sandbox.setu.co/consents/c1?expanded=true",
      "POST https://fiu-sandbox.setu.co/sessions", "GET https://fiu-sandbox.setu.co/sessions/s1"]);
    expect(calls.every((c) => c.auth === "Bearer tok" && c.inst === "inst")).toBe(true);
    expect(calls[0].body).toMatchObject({ vua: "9876543210", dataRange: { from: from.toISOString(), to: to.toISOString() }, consentDuration: { unit: "MONTH", value: "12" } });
    expect(calls[2].body).toEqual({ consentId: "c1", dataRange: { from: from.toISOString(), to: to.toISOString() }, format: "json" });
  });
  it("maps HTTP failures to codes without the provider's text", async () => {
    const p = setuAggregator({ baseUrl: "https://x", token: "t", productInstanceId: "i", timeoutMs: 1000, fetchImpl: (async () => new Response("account 1234567890 not found", { status: 404 })) as unknown as typeof fetch });
    await expect(p.consentStatus("c")).rejects.toThrow("AA_HTTP_404");
  });
});

describe("mock aggregator", () => {
  it("approves at once and mirrors the hints, labelled MOCK", async () => {
    expect((await mockAggregator.consentStatus("x")).status).toBe("ACTIVE");
    const r = await mockAggregator.fetchSession("s", { today: "2026-12-04", recorded: [{ id: "p1", direction: "IN", amountPaise: 500000, date: "2026-12-01", reference: "UTR1" }], unpaid: [{ id: "i1", kind: "PURCHASE", number: "TS/501", party: "TexSource", openPaise: 105000 }] });
    const lines = r.accounts[0].lines;
    expect(lines.map((l) => [l.externalId, l.amountPaise])).toEqual([["MOCK-P-p1", 500000], ["MOCK-I-i1", -105000], ["MOCK-FEE-2026-12-04", -23600], ["MOCK-INT-2026-12", 41250]]);
    expect(lines.every((l) => l.description.startsWith("MOCK"))).toBe(true);
  });
});
