import "server-only";
import { getEnv } from "@/lib/env";
import { aaToLines, type AaFetch, type AaProvider } from "./aa-types";
export * from "./aa-types";

/**
 * Account Aggregator adapters (Day 9). The business owner approves a consent in their AA app once; after that
 * AccuLedger asks for a "data session" for a date range, and fetches the bank transactions when the bank is ready.
 *
 * • setu: Setu AA Gateway (FIU side). Paths follow Setu's published API (POST /consents, GET /consents/:id,
 *   POST /sessions, GET /sessions/:id; sandbox https://fiu-sandbox.setu.co). NOT TESTED against Setu: it needs a
 *   Setu account, an FIU product instance and, for real bank accounts, production approval. Access-token refresh is
 *   not implemented (SETU_AA_ACCESS_TOKEN is read as given).
 * • mock: development only. Approves instantly and returns made-up transactions labelled MOCK.
 */
export function accountAggregatorProvider(): AaProvider | null {
  const e = getEnv();
  if (e.ACCOUNT_AGGREGATOR_PROVIDER === "mock" && e.NODE_ENV !== "production") return mockAggregator;
  if (e.ACCOUNT_AGGREGATOR_PROVIDER === "setu" && e.SETU_AA_ACCESS_TOKEN && e.SETU_AA_PRODUCT_INSTANCE_ID)
    return setuAggregator({ baseUrl: e.SETU_AA_BASE_URL, token: e.SETU_AA_ACCESS_TOKEN, productInstanceId: e.SETU_AA_PRODUCT_INSTANCE_ID, timeoutMs: e.PROVIDER_TIMEOUT_MS });
  return null;
}

export function setuAggregator(cfg: { baseUrl: string; token: string; productInstanceId: string; timeoutMs: number; fetchImpl?: typeof fetch }): AaProvider {
  const f = cfg.fetchImpl ?? fetch;
  const call = async <T,>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> => {
    const ac = new AbortController(); const t = setTimeout(() => ac.abort(), cfg.timeoutMs);
    try {
      const res = await f(`${cfg.baseUrl.replace(/\/$/, "")}${path}`, {
        method, signal: ac.signal, body: body === undefined ? undefined : JSON.stringify(body),
        headers: { authorization: `Bearer ${cfg.token}`, "x-product-instance-id": cfg.productInstanceId, "content-type": "application/json" },
      });
      if (!res.ok) throw new Error(`AA_HTTP_${res.status}`); // provider error text is not kept (it may echo account data)
      return (await res.json()) as T;
    } catch (e) {
      throw new Error((e as Error).name === "AbortError" ? "AA_TIMEOUT" : (e as Error).message.startsWith("AA_") ? (e as Error).message : "AA_NETWORK");
    } finally { clearTimeout(t); }
  };
  return {
    id: "setu", isMock: false,
    async createConsent({ mobile, from, to, redirectUrl }) {
      const r = await call<{ id: string; url: string; status: string }>("POST", "/consents", {
        consentDuration: { unit: "MONTH", value: "12" }, vua: mobile, dataRange: { from: from.toISOString(), to: to.toISOString() }, context: [], redirectUrl,
      });
      return { consentId: r.id, url: r.url };
    },
    async consentStatus(consentId) {
      const r = await call<{ status: string; accountsLinked?: { maskedAccNumber?: string; fipId?: string }[] }>("GET", `/consents/${encodeURIComponent(consentId)}?expanded=true`);
      const a = r.accountsLinked?.[0];
      return { status: normaliseConsent(r.status), maskedAccount: a?.maskedAccNumber ?? null, fipId: a?.fipId ?? null };
    },
    async createSession(consentId, from, to) {
      const r = await call<{ id: string }>("POST", "/sessions", { consentId, dataRange: { from: from.toISOString(), to: to.toISOString() }, format: "json" });
      return { sessionId: r.id };
    },
    async fetchSession(sessionId) {
      return parseSetuSession(await call<unknown>("GET", `/sessions/${encodeURIComponent(sessionId)}`));
    },
  };
}

export function normaliseConsent(s: string): "PENDING" | "ACTIVE" | "PAUSED" | "REVOKED" | "EXPIRED" | "REJECTED" | "FAILED" {
  const u = (s ?? "").toUpperCase();
  return u === "ACTIVE" || u === "APPROVED" ? "ACTIVE" : u === "PAUSED" ? "PAUSED" : u === "REVOKED" ? "REVOKED" : u === "EXPIRED" ? "EXPIRED" : u === "REJECTED" ? "REJECTED" : u === "FAILED" ? "FAILED" : "PENDING";
}

type SetuTxn = { txnId?: string; type?: string; amount?: string | number; currentBalance?: string | number; transactionTimestamp?: string; valueDate?: string; narration?: string; reference?: string; mode?: string };
/** Reads Setu's GET /sessions/:id body (transactions under data.account.transactions.transaction or decryptedFI). */
export function parseSetuSession(body: unknown): AaFetch {
  const b = body as { status?: string; fips?: { fipID?: string; accounts?: { maskedAccNumber?: string; status?: string; data?: { account?: { transactions?: { transaction?: SetuTxn[] } } }; decryptedFI?: { account?: { transactions?: { transaction?: SetuTxn[] } } } }[] }[] };
  const st = (b?.status ?? "").toUpperCase();
  const status = st === "COMPLETED" ? "COMPLETED" : st === "PARTIAL" ? "PARTIAL" : st === "FAILED" ? "FAILED" : st === "EXPIRED" ? "EXPIRED" : "PENDING";
  const accounts = (b?.fips ?? []).flatMap((fip) => (fip.accounts ?? []).map((a) => {
    const txns = a.data?.account?.transactions?.transaction ?? a.decryptedFI?.account?.transactions?.transaction ?? [];
    return { maskedAccount: a.maskedAccNumber ?? null, fipId: fip.fipID ?? null, lines: aaToLines(txns) };
  }));
  return { status, accounts };
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
/** Development mock: consent is approved at once; a session mirrors the hints it is given (labelled MOCK). */
export const mockAggregator: AaProvider = {
  id: "mock", isMock: true,
  async createConsent({ orgId }) { return { consentId: `MOCK-${orgId.slice(0, 8)}-${Date.now().toString(36)}`, url: null }; },
  async consentStatus() { return { status: "ACTIVE", maskedAccount: "XXXXXX0001", fipId: "MOCK-FIP" }; },
  async createSession(consentId, from, to) { return { sessionId: `${consentId}:${iso(from)}:${iso(to)}` }; },
  async fetchSession(_sessionId, hints) {
    const txns: SetuTxn[] = [];
    for (const p of hints?.recorded ?? []) // what the books already show → should reconcile automatically
      txns.push({ txnId: `MOCK-P-${p.id}`, type: p.direction === "IN" ? "CREDIT" : "DEBIT", amount: (p.amountPaise / 100).toFixed(2), valueDate: p.date, narration: `MOCK ${p.direction === "IN" ? "NEFT CR" : "NEFT DR"} ${p.reference ?? ""}`.trim(), reference: p.reference ?? undefined });
    for (const i of hints?.unpaid ?? []) // paid at the bank but not yet in the books → suggested for a person
      txns.push({ txnId: `MOCK-I-${i.id}`, type: i.kind === "SALES" ? "CREDIT" : "DEBIT", amount: (i.openPaise / 100).toFixed(2), valueDate: hints!.today, narration: `MOCK ${i.kind === "SALES" ? "IMPS CR" : "IMPS DR"} ${i.party ?? ""} ${i.number}`.trim() });
    if (hints) {
      txns.push({ txnId: `MOCK-FEE-${hints.today}`, type: "DEBIT", amount: "236.00", valueDate: hints.today, narration: "MOCK BANK CHARGES" });
      txns.push({ txnId: `MOCK-INT-${hints.today.slice(0, 7)}`, type: "CREDIT", amount: "412.50", valueDate: hints.today, narration: "MOCK SAVINGS INTEREST" });
    }
    return { status: "COMPLETED", accounts: [{ maskedAccount: "XXXXXX0001", fipId: "MOCK-FIP", lines: aaToLines(txns) }] };
  },
};
