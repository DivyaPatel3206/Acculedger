import "server-only";
import { withTenant, type Tx } from "@/server/db/tenant";
import { assertCan, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { CHART, KEY_BY_CODE, type AccountKey } from "./chart";
import { RULES_VERSION, assertBalanced, reversalOf, type JournalEvent, type Line } from "./posting-rules";

/**
 * Accounting service layer. The ONLY code that writes journals and ledger lines. Every call runs inside the caller's
 * withTenant transaction, so a posting commits or rolls back together with the business change that caused it.
 *
 * Guarantees (database-enforced, see migration 0004):
 *  - one journal per (org, event, source)  -> INSERT ... ON CONFLICT DO NOTHING makes posting idempotent
 *  - debits = credits, >= 2 lines           -> deferred constraint trigger checked at COMMIT
 *  - journals/lines are append-only         -> corrections are REVERSAL journals, at most one per journal
 */
export type Poster = Pick<Actor, "userId">;
export type PostInput = {
  orgId: string; actor: Poster; event: Exclude<JournalEvent, "REVERSAL">; sourceType: string; sourceId: string;
  invoiceId?: string | null; entryDate: Date | string; memo?: string; lines: Line[];
};
export type PostResult = { journalId: string; posted: boolean };
const day = (d: Date | string) => (typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10));

/** Creates the system chart for the org if missing and returns account ids by key. */
export async function ensureChart(tx: Tx, orgId: string): Promise<Record<AccountKey, string>> {
  await tx.ledgerAccount.createMany({
    data: Object.values(CHART).map((a) => ({ orgId, code: a.code, name: a.name, type: a.type, isSystem: true })),
    skipDuplicates: true,
  });
  const rows = await tx.ledgerAccount.findMany({ where: { orgId, code: { in: Object.values(CHART).map((a) => a.code) } }, select: { id: true, code: true } });
  return Object.fromEntries(rows.map((r) => [KEY_BY_CODE[r.code], r.id])) as Record<AccountKey, string>;
}

async function insertJournal(tx: Tx, j: { orgId: string; event: JournalEvent; sourceType: string; sourceId: string; invoiceId: string | null; entryDate: string; memo: string | null; reverses: string | null; postedBy: string }) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO journals ("orgId", "eventType", "sourceType", "sourceId", "invoiceId", "entryDate", memo, "reversesJournalId", "ruleVersion", "postedBy")
    VALUES (${j.orgId}::uuid, ${j.event}::"JournalEvent", ${j.sourceType}, ${j.sourceId}::uuid, ${j.invoiceId}::uuid, ${j.entryDate}::date, ${j.memo}, ${j.reverses}::uuid, ${RULES_VERSION}, ${j.postedBy}::uuid)
    ON CONFLICT ("orgId", "eventType", "sourceId") DO NOTHING
    RETURNING id`;
  return rows[0]?.id ?? null;
}
async function existing(tx: Tx, orgId: string, event: JournalEvent, sourceId: string) {
  return (await tx.journal.findFirstOrThrow({ where: { orgId, eventType: event, sourceId }, select: { id: true } })).id;
}

/** Idempotent: posting the same (event, source) twice returns the first journal with posted = false. */
export async function postJournal(tx: Tx, p: PostInput): Promise<PostResult> {
  const lines = assertBalanced(p.lines);
  const accounts = await ensureChart(tx, p.orgId);
  const entryDate = day(p.entryDate);
  const id = await insertJournal(tx, { orgId: p.orgId, event: p.event, sourceType: p.sourceType, sourceId: p.sourceId, invoiceId: p.invoiceId ?? null, entryDate, memo: p.memo ?? null, reverses: null, postedBy: p.actor.userId });
  if (!id) return { journalId: await existing(tx, p.orgId, p.event, p.sourceId), posted: false };
  await tx.ledgerEntry.createMany({
    data: lines.map((l) => ({ orgId: p.orgId, journalId: id, accountId: accounts[l.account], entryDate: new Date(`${entryDate}T00:00:00.000Z`), debitPaise: l.debitPaise, creditPaise: l.creditPaise, memo: l.memo ?? p.memo ?? null, createdBy: p.actor.userId })),
  });
  return { journalId: id, posted: true };
}

/** Reverses a journal exactly once (second call returns the existing reversal). */
export async function reverseJournal(tx: Tx, orgId: string, actor: Poster, journalId: string, memo: string, entryDate: Date | string = new Date()): Promise<PostResult> {
  const j = await tx.journal.findFirst({ where: { id: journalId, orgId }, include: { entries: { include: { account: { select: { code: true } } } } } });
  if (!j) throw new Error("journal not found");
  if (j.eventType === "REVERSAL") throw new Error("a reversal cannot itself be reversed; post a new entry instead");
  const lines = reversalOf(j.entries.map((e) => ({ account: KEY_BY_CODE[e.account.code], debitPaise: e.debitPaise, creditPaise: e.creditPaise })));
  const accounts = await ensureChart(tx, orgId);
  const date = day(entryDate);
  const id = await insertJournal(tx, { orgId, event: "REVERSAL", sourceType: "journal", sourceId: journalId, invoiceId: j.invoiceId, entryDate: date, memo, reverses: journalId, postedBy: actor.userId });
  if (!id) return { journalId: await existing(tx, orgId, "REVERSAL", journalId), posted: false };
  await tx.ledgerEntry.createMany({
    data: lines.map((l) => ({ orgId, journalId: id, accountId: accounts[l.account], entryDate: new Date(`${date}T00:00:00.000Z`), debitPaise: l.debitPaise, creditPaise: l.creditPaise, memo, createdBy: actor.userId })),
  });
  return { journalId: id, posted: true };
}

/** Reverses every not-yet-reversed journal attached to an invoice (used when an invoice is cancelled). */
export async function reverseInvoiceJournals(tx: Tx, orgId: string, actor: Poster, invoiceId: string, memo: string) {
  const open = await tx.journal.findMany({ where: { orgId, invoiceId, eventType: { not: "REVERSAL" }, reversedBy: { is: null } }, select: { id: true }, orderBy: { createdAt: "asc" } });
  const out: PostResult[] = [];
  for (const j of open) out.push(await reverseJournal(tx, orgId, actor, j.id, memo));
  return out;
}

// ───────────── Reads ─────────────
export async function listJournals(actor: Actor, orgId: string, opts: { take?: number; before?: Date } = {}) {
  assertCan(actor, "ledger:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const rows = await tx.journal.findMany({
      where: { orgId, ...(opts.before ? { createdAt: { lt: opts.before } } : {}) },
      orderBy: [{ entryDate: "desc" }, { createdAt: "desc" }],
      take: Math.min(opts.take ?? 50, 200),
      include: { entries: { include: { account: { select: { code: true, name: true } } }, orderBy: { debitPaise: "desc" } }, invoice: { select: { number: true, kind: true } } },
    });
    return rows.map((j) => ({
      id: j.id, eventType: j.eventType, entryDate: j.entryDate, memo: j.memo, invoice: j.invoice, reversesJournalId: j.reversesJournalId, ruleVersion: j.ruleVersion,
      lines: j.entries.map((e) => ({ code: e.account.code, account: e.account.name, debitPaise: e.debitPaise, creditPaise: e.creditPaise })),
    }));
  });
}

/** Per-account movement sums (optionally in a date window), for reports. Runs inside a caller's transaction. */
export async function accountMovements(tx: Tx, orgId: string, from?: Date, to?: Date) {
  return tx.$queryRaw<{ code: string; debitPaise: bigint; creditPaise: bigint }[]>`
    SELECT a.code, COALESCE(sum(e."debitPaise"), 0)::bigint AS "debitPaise", COALESCE(sum(e."creditPaise"), 0)::bigint AS "creditPaise"
    FROM ledger_entries e JOIN ledger_accounts a ON a.id = e."accountId"
    WHERE e."orgId" = ${orgId}::uuid
      AND (${from ?? null}::date IS NULL OR e."entryDate" >= ${from ?? null}::date)
      AND (${to ?? null}::date IS NULL OR e."entryDate" <= ${to ?? null}::date)
    GROUP BY a.code`;
}
/** Per-month, per-account movement sums. */
export async function monthlyMovements(tx: Tx, orgId: string, from: Date, to: Date) {
  return tx.$queryRaw<{ month: string; code: string; debitPaise: bigint; creditPaise: bigint }[]>`
    SELECT to_char(e."entryDate", 'YYYY-MM') AS month, a.code, sum(e."debitPaise")::bigint AS "debitPaise", sum(e."creditPaise")::bigint AS "creditPaise"
    FROM ledger_entries e JOIN ledger_accounts a ON a.id = e."accountId"
    WHERE e."orgId" = ${orgId}::uuid AND e."entryDate" >= ${from}::date AND e."entryDate" <= ${to}::date
    GROUP BY 1, 2`;
}
