/**
 * GSTIN verification policy. Pure. Local checks are FORMAT and CHECKSUM only — they never mean the GSTIN exists,
 * is active, or belongs to the business. Only a non-mock provider result can be labelled verified.
 */
import { GSTIN_RE, gstinCheckChar, isStateCode } from "@/lib/validation/india";

export type LocalCheck = { normalized: string; formatValid: boolean; checksumValid: boolean; stateCode: string | null; pan: string | null; problems: string[] };
export function localCheck(input: string): LocalCheck {
  const g = input.trim().toUpperCase();
  const problems: string[] = [];
  const formatValid = GSTIN_RE.test(g);
  if (!formatValid) problems.push("FORMAT");
  const stateOk = formatValid && isStateCode(g.slice(0, 2));
  if (formatValid && !stateOk) problems.push("STATE_CODE");
  const checksumValid = formatValid && gstinCheckChar(g.slice(0, 14)) === g[14];
  if (formatValid && !checksumValid) problems.push("CHECKSUM");
  return { normalized: g, formatValid: formatValid && stateOk, checksumValid, stateCode: formatValid ? g.slice(0, 2) : null, pan: formatValid ? g.slice(2, 12) : null, problems };
}

export type ProviderStatus = "ACTIVE" | "CANCELLED" | "SUSPENDED" | "INACTIVE" | "NOT_FOUND" | "ERROR";
export type Outcome = "NOT_VERIFIED" | "MOCK_CHECKED" | "PROVIDER_VERIFIED" | "FAILED";
const HOUR = 3_600_000, DAY = 24 * HOUR;
/**
 * Cache lifetime of a stored result before a re-check is required:
 *   ACTIVE 30 days · CANCELLED/SUSPENDED/INACTIVE 7 days · NOT_FOUND 1 day · ERROR not cached · mock 1 day.
 * Registration status can change at any time; a stale result is shown with its check date and a "re-check" prompt.
 */
export function expiryFor(status: ProviderStatus, isMock: boolean, checkedAt: Date): Date | null {
  if (status === "ERROR") return null;
  const ms = isMock ? DAY : status === "ACTIVE" ? 30 * DAY : status === "NOT_FOUND" ? DAY : 7 * DAY;
  return new Date(checkedAt.getTime() + ms);
}
export function outcomeFor(status: ProviderStatus, isMock: boolean, nameMatches: boolean | null): Outcome {
  if (status === "ERROR") return "NOT_VERIFIED";
  if (isMock) return "MOCK_CHECKED";
  if (status === "ACTIVE" && nameMatches !== false) return "PROVIDER_VERIFIED";
  return "FAILED";
}
export const isFresh = (r: { expiresAt: Date | null }, now: Date) => !!r.expiresAt && r.expiresAt.getTime() > now.getTime();

const norm = (s: string) => s.toUpperCase().replace(/\b(PRIVATE|PVT|LIMITED|LTD|LLP|M\/S|THE)\b/g, "").replace(/[^A-Z0-9]/g, "");
/** Legal-name comparison after removing punctuation and common company suffixes. null when unknown. */
export const namesMatch = (a: string | null | undefined, b: string | null | undefined) => (!a || !b ? null : norm(a) === norm(b));

export function label(r: { provider: string; isMock: boolean; outcome: Outcome; registrationStatus: string | null; checkedAt: Date; expiresAt: Date | null }, now: Date): string {
  const when = r.checkedAt.toISOString().slice(0, 10);
  const stale = !isFresh(r, now) ? " · re-check due" : "";
  if (r.provider === "local-format") return `Format and checksum only (not verified) · ${when}`;
  if (r.isMock) return `MOCK result (development only, not an official verification) · ${when}`;
  if (r.outcome === "PROVIDER_VERIFIED") return `Verified by ${r.provider}: ${r.registrationStatus ?? "active"} · ${when}${stale}`;
  if (r.outcome === "FAILED") return `${r.provider}: ${r.registrationStatus ?? "not active"} · ${when}${stale}`;
  return `Check failed (${r.provider}); not verified · ${when}`;
}
