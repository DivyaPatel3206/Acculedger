/**
 * Maps errors raised by the SECURITY DEFINER functions (migration 0004) to service errors. The SQL messages are
 * written to be safe to show users; anything unrecognised becomes a generic error upstream.
 */
export class ForbiddenDbError extends Error { name = "ForbiddenDbError"; }
export class NotFoundDbError extends Error { name = "NotFoundDbError"; }
/** Business-rule refusal (invalid state transition, stale data, invalid input). */
export class RuleError extends Error { name = "RuleError"; constructor(message: string, public sqlState: string) { super(message); } }

type Any = { code?: string; message?: string; meta?: Record<string, unknown>; cause?: unknown };
/** Best effort across Prisma's raw-query error shapes (P2010 meta, driver-adapter cause, message text). */
export function pgError(e: unknown): { state: string | null; message: string } {
  const x = e as Any;
  const meta = (x?.meta ?? {}) as Record<string, unknown>;
  const adapter = (meta.driverAdapterError as Any | undefined)?.cause as Any | undefined;
  const cause = x?.cause as Any | undefined;
  const text = String(x?.message ?? "");
  const state =
    (typeof meta.code === "string" && /^[0-9A-Z]{5}$/.test(meta.code) ? meta.code : null) ??
    (adapter && typeof (adapter as Record<string, unknown>).originalCode === "string" ? String((adapter as Record<string, unknown>).originalCode) : null) ??
    (cause && typeof cause.code === "string" && /^[0-9A-Z]{5}$/.test(cause.code) ? cause.code : null) ??
    (/Code: `([0-9A-Z]{5})`/.exec(text)?.[1] ?? null);
  const message =
    (typeof meta.message === "string" ? meta.message : null) ??
    (adapter && typeof (adapter as Record<string, unknown>).originalMessage === "string" ? String((adapter as Record<string, unknown>).originalMessage) : null) ??
    (cause?.message as string | undefined) ??
    /Message: `(.*?)`/s.exec(text)?.[1] ??
    text;
  return { state, message: message.replace(/^ERROR:\s*/, "").split("\n")[0] };
}

/** Re-throws database refusals as typed errors; leaves unrelated errors untouched. */
export function mapDbError(e: unknown): never {
  const { state, message } = pgError(e);
  if (state === "42501") throw new ForbiddenDbError(message);
  if (state === "P0002") throw new NotFoundDbError(message);
  if (state && ["23514", "40001", "22023", "22P02"].includes(state)) throw new RuleError(state === "22P02" ? "Invalid value." : message, state);
  throw e;
}
