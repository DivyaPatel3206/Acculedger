/** Account Aggregator types and the transaction mapping (pure; shared by adapters and tests). */
export type ConsentStatus = "PENDING" | "ACTIVE" | "PAUSED" | "REVOKED" | "EXPIRED" | "REJECTED" | "FAILED";
export type AaLine = { externalId: string; txnDate: string; amountPaise: number; description: string; reference: string | null; balancePaise: number | null };
export type AaFetch = { status: "PENDING" | "PARTIAL" | "COMPLETED" | "FAILED" | "EXPIRED"; accounts: { maskedAccount: string | null; fipId: string | null; lines: AaLine[] }[] };
export type MockHints = {
  today: string;
  recorded: { id: string; direction: "IN" | "OUT"; amountPaise: number; date: string; reference: string | null }[];
  unpaid: { id: string; kind: "SALES" | "PURCHASE"; number: string; party: string | null; openPaise: number }[];
};
export interface AaProvider {
  readonly id: string;
  readonly isMock: boolean;
  createConsent(q: { orgId: string; mobile: string; from: Date; to: Date; redirectUrl: string }): Promise<{ consentId: string; url: string | null }>;
  consentStatus(consentId: string): Promise<{ status: ConsentStatus; maskedAccount: string | null; fipId: string | null }>;
  createSession(consentId: string, from: Date, to: Date): Promise<{ sessionId: string }>;
  fetchSession(sessionId: string, hints?: MockHints): Promise<AaFetch>;
}

const paise = (v: string | number | undefined): number | null => {
  if (v === undefined || v === null || v === "") return null;
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(String(v).replace(/,/g, "").trim());
  return m ? (m[1] ? -1 : 1) * (Number(m[2]) * 100 + Number((m[3] ?? "").padEnd(2, "0"))) : null;
};

/** ReBIT deposit transactions → statement lines. Credits are positive, debits negative; unusable rows are dropped. */
export function aaToLines(txns: readonly { txnId?: string; type?: string; amount?: string | number; currentBalance?: string | number; transactionTimestamp?: string; valueDate?: string; narration?: string; reference?: string }[]): AaLine[] {
  const out: AaLine[] = [];
  for (const t of txns) {
    const amt = paise(t.amount), type = (t.type ?? "").toUpperCase();
    const date = (t.valueDate ?? t.transactionTimestamp ?? "").slice(0, 10);
    if (!t.txnId || amt === null || amt === 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date) || (type !== "CREDIT" && type !== "DEBIT")) continue;
    out.push({
      externalId: t.txnId.slice(0, 120), txnDate: date, amountPaise: (type === "CREDIT" ? 1 : -1) * Math.abs(amt),
      description: (t.narration ?? "").replace(/\s+/g, " ").trim().slice(0, 500) || type, reference: t.reference?.slice(0, 100) || null, balancePaise: paise(t.currentBalance),
    });
  }
  return out;
}
