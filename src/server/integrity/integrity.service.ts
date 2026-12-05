import "server-only";
import { getEnv } from "@/lib/env";
import { type TenantContext, withTenant, type Tx } from "@/server/db/tenant";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { assertCan, can, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { gstinChecksumOk } from "@/lib/validation/india";
import { merkleProof, merkleRoot, verifyChain, verifyProof, type ChainEntry } from "./merkle";

/**
 * Integrity proofs. Authoritative verification runs in PostgreSQL (audit_chain_verify, invoice_integrity_status);
 * exports can be verified offline with verifyChain()/verifyProof(). External anchoring (OpenTimestamps / public
 * chains) is NOT implemented: FEATURE_EXTERNAL_INTEGRITY_ANCHORING only exposes a digest you can stamp yourself,
 * and anchorStatus stays NOT_ANCHORED. Only hashes would ever leave the system — never invoice contents.
 */
export const EXPORT_MAX = 5000, BATCH_MAX = 5000;
type VerifyRow = { ok: boolean; checked: bigint; firstBadSeq: bigint | null; reason: string | null; headSeq: bigint | null; headHash: string | null };

export async function verifyAuditChain(actor: Actor, orgId: string) {
  assertCan(actor, "audit_log:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const [r] = await tx.$queryRaw<VerifyRow[]>`SELECT * FROM audit_chain_verify()`;
    const batches = await verifyBatches(tx, orgId);
    await recordAudit(tx, { orgId, actor, action: "integrity.chain_verified", entityType: "organization", entityId: orgId, after: { ok: r.ok, checked: Number(r.checked), firstBadSeq: r.firstBadSeq == null ? null : Number(r.firstBadSeq), batchesOk: batches.every((b) => b.ok) } });
    return { ok: r.ok, checked: Number(r.checked), firstBadSeq: r.firstBadSeq == null ? null : Number(r.firstBadSeq), reason: r.reason, headSeq: r.headSeq == null ? null : Number(r.headSeq), headHash: r.headHash, verifiedAt: new Date().toISOString(), batches };
  });
}

async function chainSegment(tx: Tx, orgId: string, fromSeq: number, toSeq: number) {
  return tx.$queryRaw<{ seq: bigint; prevHash: string; hash: string; canonical: string }[]>`
    SELECT a.seq, a."prevHash", a.hash, audit_canonical(a) AS canonical FROM audit_logs a
    WHERE a."orgId" = ${orgId}::uuid AND a.seq BETWEEN ${fromSeq} AND ${toSeq} ORDER BY a.seq`;
}
const toEntries = (rows: { seq: bigint; prevHash: string; hash: string; canonical: string }[]): ChainEntry[] => rows.map((r) => ({ seq: Number(r.seq), prevHash: r.prevHash, hash: r.hash, canonical: r.canonical }));

/** Exportable proof bundle for offline verification (canonical rows include the audit payloads of this org). */
export async function exportChain(actor: Actor, orgId: string, fromSeq = 1, toSeq?: number) {
  assertCan(actor, "audit_log:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const [h] = await tx.$queryRaw<{ seq: bigint; hash: string }[]>`SELECT * FROM audit_chain_head()`;
    const end = Math.min(toSeq ?? Number(h?.seq ?? 0), fromSeq + EXPORT_MAX - 1);
    const entries = toEntries(await chainSegment(tx, orgId, fromSeq, end));
    const prev = fromSeq > 1 ? (await chainSegment(tx, orgId, fromSeq - 1, fromSeq - 1))[0]?.hash : undefined;
    const check = verifyChain(entries, prev ? { expectPrev: prev } : {});
    // Auditors may be scoped to some resources only, while audit payloads span all of them: they receive the
    // hash linkage (seq, prevHash, hash) — enough to prove the chain is unbroken — but not the canonical payloads.
    const hashesOnly = actor.persona === "AUDITOR";
    await recordAudit(tx, { orgId, actor, action: "integrity.chain_exported", entityType: "organization", entityId: orgId, after: { fromSeq, toSeq: end, entries: entries.length, hashesOnly } });
    return {
      format: hashesOnly ? "acculedger-audit-chain-links-v1" : "acculedger-audit-chain-v1", orgId, exportedAt: new Date().toISOString(), fromSeq, toSeq: end, previousHash: prev ?? null, head: { seq: Number(h?.seq ?? 0), hash: h?.hash ?? null },
      verification: check, entries: hashesOnly ? entries.map(({ canonical: _c, ...e }) => e) : entries,
      howToVerify: hashesOnly
        ? "Links only: each entry's prevHash equals the previous entry's hash and seq has no gaps. Content verification (sha256(canonical) == hash) requires a member export or audit_chain_verify() in the database."
        : "For each entry: sha256(canonical) == hash; canonical[1] == seq; canonical[2] == prevHash == previous entry's hash (genesis = 64 zeros).",
    };
  });
}

/** Creates the next Merkle batch over unbatched chain entries (append-only; chained via previousRootHash). */
export async function createIntegrityBatch(actor: Actor, orgId: string) {
  assertCan(actor, "audit_log:manage", { orgId });
  return createIntegrityBatchIn(ctxFor(actor, orgId), actor, orgId);
}
/** Day 9: the sealing itself; the daily job calls it as the system user to seal each day's new entries. */
export async function createIntegrityBatchIn(ctx: TenantContext, actor: Actor, orgId: string) {
  return withTenant(ctx, async (tx) => {
    const last = await tx.integrityBatch.findFirst({ where: { orgId }, orderBy: { batchNumber: "desc" } });
    const fromSeq = Number(last?.toSeq ?? 0n) + 1;
    const [h] = await tx.$queryRaw<{ seq: bigint }[]>`SELECT seq FROM audit_chain_head()`;
    const toSeq = Math.min(Number(h?.seq ?? 0), fromSeq + BATCH_MAX - 1);
    if (toSeq < fromSeq) throw new RuleError("No new audit entries since the last batch.", "P0001");
    const rows = await chainSegment(tx, orgId, fromSeq, toSeq);
    const entries = toEntries(rows);
    const check = verifyChain(entries, fromSeq > 1 ? { expectPrev: (await chainSegment(tx, orgId, fromSeq - 1, fromSeq - 1))[0]?.hash } : {});
    if (!check.ok) throw new RuleError(`The audit chain fails verification at entry ${check.firstBadSeq} (${check.reason}); no batch was sealed.`, "23514");
    const root = merkleRoot(entries.map((e) => e.hash));
    const b = await tx.integrityBatch.create({ data: {
      orgId, batchNumber: (last?.batchNumber ?? 0) + 1, firstLogAt: new Date(JSON.parse(entries[0].canonical)[12]), lastLogAt: new Date(JSON.parse(entries[entries.length - 1].canonical)[12]),
      entryCount: entries.length, fromSeq: BigInt(fromSeq), toSeq: BigInt(toSeq), rootHash: root, previousRootHash: last?.rootHash ?? null, createdBy: actor.userId,
    } });
    await recordAudit(tx, { orgId, actor, action: "integrity.batch_sealed", entityType: "integrity_batch", entityId: b.id, after: { batchNumber: b.batchNumber, fromSeq, toSeq, rootHash: root } });
    return b;
  });
}
async function verifyBatches(tx: Tx, orgId: string) {
  const bs = await tx.integrityBatch.findMany({ where: { orgId, fromSeq: { not: null } }, orderBy: { batchNumber: "asc" }, take: 200 });
  const out: { batchNumber: number; ok: boolean; rootHash: string; entries: number; anchored: false }[] = [];
  let prevRoot: string | null = null;
  for (const b of bs) {
    const rows = await chainSegment(tx, orgId, Number(b.fromSeq), Number(b.toSeq));
    const ok = rows.length === b.entryCount && merkleRoot(rows.map((r) => r.hash)) === b.rootHash && (b.previousRootHash ?? null) === prevRoot;
    out.push({ batchNumber: b.batchNumber, ok, rootHash: b.rootHash, entries: b.entryCount, anchored: false });
    prevRoot = b.rootHash;
  }
  return out;
}

/** Merkle inclusion proof for one audit entry (if a batch covers it). */
async function inclusionProof(tx: Tx, orgId: string, seq: number) {
  const b = await tx.integrityBatch.findFirst({ where: { orgId, fromSeq: { lte: BigInt(seq) }, toSeq: { gte: BigInt(seq) } } });
  if (!b) return null;
  const rows = await chainSegment(tx, orgId, Number(b.fromSeq), Number(b.toSeq));
  const leaves = rows.map((r) => r.hash), i = seq - Number(b.fromSeq);
  const proof = merkleProof(leaves, i);
  return { batchNumber: b.batchNumber, rootHash: b.rootHash, proof, verified: verifyProof(leaves[i], proof, b.rootHash) };
}

/**
 * Transaction Passport: one view of an invoice/transaction's states, each section included only if the actor may
 * read it. Links: OCR/review, GSTIN and HSN state, buyer confirmation and disputes, payments, risk checks, audit
 * trail, and integrity (fingerprint match + chain verification of its events).
 */
export async function getPassport(actor: Actor, orgId: string, invoiceId: string) {
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const v = await tx.invoice.findFirst({ where: { id: invoiceId, orgId }, include: { items: { orderBy: { lineNo: "asc" } }, customer: { select: { id: true, name: true, phone: true } }, supplier: { select: { id: true, name: true } } } });
    if (!v || !can(actor, v.kind === "SALES" ? "sales:read" : "purchases:read", { orgId, date: v.issueDate })) throw new NotFoundDbError();
    const may = (a: Parameters<typeof can>[1]) => can(actor, a, { orgId, date: v.issueDate });
    const [txn] = await tx.transaction.findMany({ where: { orgId, invoiceId }, select: { id: true, txnNumber: true, status: true, relationship: true, sharedTransactionId: true }, take: 1 });
    const shared = txn?.sharedTransactionId ? await tx.sharedTransaction.findFirst({ where: { id: txn.sharedTransactionId }, select: { id: true, status: true, canonicalNumber: true, acceptedAt: true, snapshotHash: true, createdAt: true, cases: { select: { id: true, category: true, status: true, reason: true, createdAt: true } }, events: may("disputes:read") ? { orderBy: { createdAt: "asc" }, take: 50, select: { id: true, kind: true, createdAt: true } } : false } }) : null;
    const docs = may("documents:read") ? await tx.document.findMany({ where: { orgId, invoiceId }, select: { id: true, fileName: true, status: true, sha256: true, createdAt: true, ocrJobs: { orderBy: { createdAt: "desc" }, take: 1, select: { id: true, status: true, completedAt: true, results: { take: 1, orderBy: { createdAt: "desc" }, select: { id: true, confirmedAt: true } } } } } }) : null;
    const payments = may("payments:read") ? await tx.payment.findMany({ where: { orgId, invoiceId }, orderBy: { createdAt: "asc" }, select: { id: true, direction: true, method: true, status: true, amountPaise: true, receivedAt: true, reversedAt: true, reconciliation: true } }) : null;
    // Money story: bank entries that settle this bill's payments, and entries the matcher thinks belong to it.
    const payIds = (payments ?? []).map((x) => x.id);
    const bankLines = payments ? await tx.bankStatementLine.findMany({
      where: { orgId, OR: [...(payIds.length ? [{ paymentId: { in: payIds } }] : []), { suggestedInvoiceId: invoiceId, status: "SUGGESTED" }] },
      select: { paymentId: true, txnDate: true, status: true }, take: 50,
    }) : null;
    const party = v.kind === "SALES" ? v.buyerGstin : v.sellerGstin || null;
    const gstin = party ? await tx.gstinVerification.findFirst({ where: { orgId, gstin: party }, orderBy: { checkedAt: "desc" }, select: { outcome: true, provider: true, isMock: true, registrationStatus: true, checkedAt: true } }) : null;
    const hsn = may("products:read") ? await tx.$queryRaw<{ lineNo: number; hsnCode: string | null; confirmed: boolean | null }[]>`
      SELECT i."lineNo", i."hsnCode", (p."hsnConfirmedAt" IS NOT NULL) AS confirmed FROM invoice_items i LEFT JOIN products p ON p.id = i."productId" WHERE i."invoiceId" = ${invoiceId}::uuid ORDER BY i."lineNo"` : null;
    const alerts = may("risk:read") ? await tx.riskAlert.findMany({ where: { orgId, entityType: "invoice", entityId: invoiceId }, orderBy: { detectedAt: "desc" }, select: { id: true, ruleId: true, severity: true, status: true, title: true, detection: true, detectedAt: true, resolutionCode: true } }) : null;
    const trailIds = [invoiceId, txn?.id, shared?.id, ...(payments ?? []).map((p) => p.id), ...(docs ?? []).map((d) => d.id), ...(alerts ?? []).map((a) => a.id)].filter(Boolean) as string[];
    const trail = may("audit_log:read") ? await tx.auditLog.findMany({ where: { orgId, entityId: { in: trailIds } }, orderBy: { seq: "asc" }, take: 300, select: { id: true, seq: true, action: true, entityType: true, actorUserId: true, actorPersona: true, createdAt: true, before: true, after: true, hash: true, prevHash: true } }) : null;
    const [fp] = await tx.$queryRaw<{ currentHash: string | null; recordedHash: string | null; recordedVersion: number | null; matches: boolean | null }[]>`SELECT * FROM invoice_integrity_status(${invoiceId}::uuid)`;
    let chain: { ok: boolean; reason: string | null; checked: number } | null = null, proofs: { seq: number; batch: number; verified: boolean }[] = [];
    if (trail) {
      const [r] = await tx.$queryRaw<VerifyRow[]>`SELECT * FROM audit_chain_verify()`;
      chain = { ok: r.ok, reason: r.reason, checked: Number(r.checked) };
      for (const t of trail.filter((x) => x.action === "integrity.invoice_snapshot").slice(-3)) {
        const p = await inclusionProof(tx, orgId, Number(t.seq));
        if (p) proofs.push({ seq: Number(t.seq), batch: p.batchNumber, verified: p.verified });
      }
    }
    if (actor.persona === "AUDITOR") await recordAudit(tx, { orgId, actor, action: "audit.passport_viewed", entityType: "invoice", entityId: invoiceId });
    return {
      invoice: v, transaction: txn ?? null, shared, documents: docs, payments, alerts, trail, hsn, bankLines,
      gstin: { value: party, formatValid: party ? gstinChecksumOk(party) : null, lastCheck: gstin },
      integrity: { fingerprint: fp ?? null, chain, proofs, anchoring: getEnv().FEATURE_EXTERNAL_INTEGRITY_ANCHORING ? "digest-export-only" : "disabled", coveredFields: COVERED_FIELDS },
      visible: { documents: !!docs, payments: !!payments, alerts: !!alerts, trail: !!trail, disputes: may("disputes:read") },
    };
  });
}
export const COVERED_FIELDS = "invoice-v1: id, org, kind, number, status, seller/buyer GSTIN and name, issue/due date, place of supply, supply type, subtotal, CGST, SGST, IGST, other charges, tax, total, paid, credited, and every line (no., description, HSN, quantity, unit price, discount, rate, taxable, tax, total).";
