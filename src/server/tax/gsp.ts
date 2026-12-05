/**
 * GSP (GST Suvidha Provider) adapter boundary (Day 9). A GSP carries data from an ASP (AccuLedger) to the GST portal.
 * AccuLedger would only SAVE a draft: the return is then checked and FILED by a person with their own OTP/EVC, on the
 * portal or in the GSP's screen. There is deliberately no "file" method.
 *
 * Only a labelled development mock exists. A real adapter needs a GSP agreement, the taxpayer's authorisation of the
 * GSP–ASP pair on the GST portal, the GSP's own API (each differs), and the GSTN JSON schema for the return; none of
 * that is implemented or tested here.
 */
export type ReturnType = "GSTR1" | "GSTR3B";
export type SaveResult = { ok: true; reference: string; isMock: boolean; message: string } | { ok: false; error: string };
export interface GspProvider {
  readonly name: string;
  readonly isMock: boolean;
  saveDraft(input: { gstin: string; period: string; returnType: ReturnType; payload: unknown }): Promise<SaveResult>;
}

/** Deterministic, offline. Never contacts the GST portal; the reference says MOCK. */
export const mockGsp: GspProvider = {
  name: "mock", isMock: true,
  async saveDraft({ gstin, period, returnType, payload }) {
    if (!/^\d{2}[A-Z0-9]{13}$/.test(gstin)) return { ok: false, error: "INVALID_GSTIN" };
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return { ok: false, error: "INVALID_PERIOD" };
    const size = JSON.stringify(payload ?? null).length;
    return { ok: true, isMock: true, reference: `MOCK-${returnType}-${period.replace("-", "")}-${gstin.slice(-4)}-${size}`, message: "Mock GSP: nothing was sent to the GST portal." };
  },
};

export function gspProvider(env: { GSP_PROVIDER: "none" | "mock"; NODE_ENV: string }): GspProvider | null {
  return env.GSP_PROVIDER === "mock" && env.NODE_ENV !== "production" ? mockGsp : null;
}
