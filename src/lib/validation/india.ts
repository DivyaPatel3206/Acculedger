const ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
export const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;

/** Check character (mod-36) for the first 14 GSTIN characters. */
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const v = ALPHABET.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(v / 36) + (v % 36);
  }
  return ALPHABET[(36 - (sum % 36)) % 36];
}
/** FORMAT + checksum only. This is NOT proof the GSTIN exists or belongs to the business. */
export const gstinChecksumOk = (g: string) =>
  GSTIN_RE.test(g) && gstinCheckChar(g.slice(0, 14)) === g[14];
/** Valid GST state/UT codes 01-38 plus 97 (other territory) and 99 (centre). */
export const isStateCode = (c: string) =>
  /^\d{2}$/.test(c) && ((+c >= 1 && +c <= 38) || c === "97" || c === "99");
