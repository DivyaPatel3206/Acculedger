import { createHash } from "node:crypto";

/**
 * Keys for the shared rate-limit table (migration 0018). Pure, so it can be unit-tested.
 * Whatever identifies the caller (an IP address, a user id, Better Auth's "ip + path") is hashed with SHA-256 before it
 * reaches the database, so the table never holds a raw address or id.
 */
export const SCOPE_RE = /^[a-z0-9_.-]{1,40}$/;
const sha = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

export function appKey(scope: string, who: string): string {
  if (!SCOPE_RE.test(scope)) throw new Error("invalid rate-limit scope");
  return `app:${scope}:${sha(`${scope}\u0000${who}`)}`;
}
export function authKey(betterAuthKey: string): string {
  return `auth:${sha(`auth\u0000${betterAuthKey}`)}`;
}
/** First address in X-Forwarded-For (set by the host's proxy), else "unknown". */
export function clientIp(forwardedFor: string | null | undefined): string {
  const first = forwardedFor?.split(",")[0]?.trim();
  return first && first.length <= 64 ? first : "unknown";
}
