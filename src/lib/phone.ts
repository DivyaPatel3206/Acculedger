/** Phone sign-in helpers (pure; safe in the browser). */
/** Indian mobile → "+91XXXXXXXXXX", or null. Accepts 98765 43210, 098765…, +91-98765… */
export function indianMobile(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  return /^[6-9]\d{9}$/.test(d) ? `+91${d}` : null;
}
/** The placeholder email a phone-only account gets. ".invalid" is reserved (RFC 2606): nothing is ever sent there. */
export const phoneEmail = (e164: string) => `${e164.replace(/\D/g, "")}@phone.acculedger.invalid`;
export const isPhoneEmail = (email: string | null | undefined) => !!email && email.endsWith("@phone.acculedger.invalid");
