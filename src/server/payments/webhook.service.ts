import "server-only";
import { applyContext, withTenant, type Tx } from "@/server/db/tenant";
import { SYSTEM, systemCtx } from "@/server/auth/system";
import { recordAudit } from "@/server/services/audit.service";
import { postJournal } from "@/server/accounting/ledger.service";
import { paymentMade, paymentReceived } from "@/server/accounting/posting-rules";
import { decide, type PaymentStatus, type ProviderEvent } from "./payment-state";
import { MalformedEventError, type NormalizedEvent } from "./providers/normalize";
import { getPaymentProvider, providerForWebhook } from "./providers";
import { ProviderError, type PaymentProvider } from "./providers/types";

/**
 * Verified webhooks are the source of truth for online payment status:
 *   1. verify the signature over the exact raw body (else 401, nothing stored)
 *   2. store the event once in provider_webhook_events (unique provider event id) and resolve the org by order id
 *   3. claim it and apply it in ONE transaction: payment status, seller invoice balance, seller ledger, buyer mirror
 *      payment, buyer invoice balance, buyer ledger, notifications, audit — or nothing
 * Failures leave the event FAILED with a backoff; reconcilePayments() retries it and also asks the provider about
 * orders whose webhook never came. A browser redirect or callback alone never reaches step 3.
 */
type Inbox = { id: string; provider: string; providerEventId: string; eventType: string; providerOrderId: string | null; providerPaymentId: string | null; amountPaise: string | number | null; currency: string | null; orgId: string | null; paymentId: string | null; payload: Record<string, unknown> };
type Received = { id: string; duplicate: boolean; status: string; orgId: string | null; paymentId: string | null };
export type WebhookResponse = { status: number; body: Record<string, unknown> };
const kindOf = (type: string): ProviderEvent["kind"] =>
  type.endsWith("payment.captured") || type.endsWith("order.paid") ? "CAPTURED" : type.endsWith("payment.authorized") ? "AUTHORIZED" : type.endsWith("payment.failed") ? "FAILED" : type.includes("refund") ? "REFUNDED" : "OTHER";

/** Stores a normalized, already-verified event (webhook or reconciliation lookup). */
export async function receiveEvent(ev: NormalizedEvent): Promise<Received> {
  return withTenant(systemCtx(), async (tx) => {
    const [{ r }] = await tx.$queryRaw<{ r: Received }[]>`
      SELECT webhook_receive(${ev.provider}, ${ev.eventId}, ${ev.type}, ${ev.orderId}, ${ev.paymentId}, ${ev.amountPaise}, ${ev.currency},
        ${JSON.stringify({ ...ev.payload, failure: ev.failureCode ? { code: ev.failureCode, reason: ev.failureReason } : undefined, occurredAt: ev.occurredAt?.toISOString() ?? null })}::jsonb) AS r`;
    return r;
  });
}

export async function handleWebhook(providerId: string, rawBody: string, headers: Headers, provider: PaymentProvider | null = providerForWebhook(providerId)): Promise<WebhookResponse> {
  if (!provider) return { status: 404, body: { error: "unknown provider" } };
  if (rawBody.length > 256_000) return { status: 413, body: { error: "too large" } };
  if (!provider.verifyWebhook(rawBody, headers)) {
    console.warn(`[webhook:${providerId}] rejected: invalid signature`); // no payload, no headers in logs
    return { status: 401, body: { error: "invalid signature" } };
  }
  let ev: NormalizedEvent;
  try { ev = provider.parseWebhook(rawBody, headers); }
  catch (e) { return { status: 400, body: { error: e instanceof MalformedEventError || e instanceof SyntaxError ? "malformed event" : "unreadable event" } }; }
  const r = await receiveEvent(ev);
  if (r.duplicate) return { status: 200, body: { ok: true, duplicate: true } };
  if (r.status === "RECEIVED") {
    try { await processInboxEvent(r.id); } catch { /* stored; the retry job picks it up */ }
  }
  return { status: 200, body: { ok: true } };
}

/** Claims and applies one stored event. Safe to call concurrently and repeatedly. Returns the final inbox status. */
export async function processInboxEvent(id: string): Promise<string> {
  const row = await withTenant(systemCtx(), async (tx) => (await tx.$queryRaw<{ r: Inbox | null }[]>`SELECT webhook_claim(${id}::uuid) AS r`)[0].r);
  if (!row) return "NOT_CLAIMED";
  if (!row.orgId || !row.paymentId) {
    await mark(id, "NEEDS_REVIEW", "UNKNOWN_ORDER");
    return "NEEDS_REVIEW";
  }
  try {
    return await withTenant(systemCtx(row.orgId), async (tx) => {
      const status = await applyEvent(tx, row);
      await tx.$executeRaw`SELECT webhook_mark(${id}::uuid, ${status}, NULL)`;
      return status;
    }, undefined);
  } catch (e) {
    await mark(id, "FAILED", (e as Error).name + ": " + String((e as Error).message).slice(0, 200));
    throw e;
  }
}
const mark = (id: string, status: string, err: string | null) => withTenant(systemCtx(), (tx) => tx.$executeRaw`SELECT webhook_mark(${id}::uuid, ${status}, ${err})`);

async function applyEvent(tx: Tx, row: Inbox): Promise<"PROCESSED" | "IGNORED" | "NEEDS_REVIEW"> {
  const orgId = row.orgId!;
  await tx.$queryRaw`SELECT id FROM payments WHERE id = ${row.paymentId}::uuid AND "orgId" = ${orgId}::uuid FOR UPDATE`;
  const p = await tx.payment.findFirst({ where: { id: row.paymentId!, orgId } });
  if (!p) return "NEEDS_REVIEW";
  // Exactly-once per provider event at the payment level too (unique (provider, providerEventId)).
  const fresh = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO payment_events ("orgId", "paymentId", source, "eventType", provider, "providerEventId", "signatureVerified", payload)
    VALUES (${orgId}::uuid, ${p.id}::uuid, ${row.eventType.startsWith("reconcile.") ? "reconciliation" : "webhook"}, ${row.eventType}, ${row.provider}, ${row.providerEventId}, true, ${JSON.stringify(row.payload)}::jsonb)
    ON CONFLICT (provider, "providerEventId") DO NOTHING RETURNING id`;
  if (fresh.length === 0) return "IGNORED";
  if (p.invoiceId) await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${p.invoiceId}::uuid FOR UPDATE`;
  const inv = p.invoiceId ? await tx.invoice.findUniqueOrThrow({ where: { id: p.invoiceId }, select: { id: true, number: true, totalPaise: true, paidPaise: true, creditedPaise: true, status: true } }) : null;
  const failure = (row.payload.failure ?? {}) as { code?: string; reason?: string };
  const event: ProviderEvent = {
    kind: kindOf(row.eventType), orderId: row.providerOrderId, paymentId: row.providerPaymentId,
    amountPaise: row.amountPaise === null ? null : BigInt(row.amountPaise), currency: row.currency, failureCode: failure.code ?? null, failureReason: failure.reason ?? null,
  };
  const open = inv ? inv.totalPaise - inv.paidPaise - inv.creditedPaise : 0n;
  const d = decide({ status: p.status as PaymentStatus, amountPaise: p.amountPaise, providerOrderId: p.providerOrderId, providerPaymentId: p.providerPaymentId, currency: p.currency }, event, inv && ["ISSUED", "PARTIALLY_PAID", "PAID"].includes(inv.status) ? open : 0n);
  const occurred = typeof row.payload.occurredAt === "string" ? new Date(row.payload.occurredAt) : new Date();

  switch (d.action) {
    case "IGNORE": return "IGNORED";
    case "REVIEW":
      await tx.payment.update({ where: { id: p.id }, data: { reconciliation: "NEEDS_REVIEW", reconciliationNote: `${d.reason} (event ${row.providerEventId})` } });
      await tx.$executeRaw`SELECT payment_notify(${p.id}::uuid, 'payment.needs_review')`;
      await recordAudit(tx, { orgId, actor: SYSTEM, action: "payment.needs_review", entityType: "payment", entityId: p.id, after: { reason: d.reason } });
      return "NEEDS_REVIEW";
    case "AUTHORIZE":
      await tx.payment.update({ where: { id: p.id }, data: { status: "AUTHORIZED", providerPaymentId: event.paymentId } });
      return "PROCESSED";
    case "FAIL":
      await tx.payment.update({ where: { id: p.id }, data: { status: "FAILED", failureCode: d.code.slice(0, 60), failureReason: d.reason?.slice(0, 300) ?? null, providerPaymentId: event.paymentId } });
      await tx.$executeRaw`SELECT payment_notify(${p.id}::uuid, 'payment.failed')`;
      await recordAudit(tx, { orgId, actor: SYSTEM, action: "payment.failed", entityType: "payment", entityId: p.id, after: { code: d.code } });
      return "PROCESSED";
    case "CAPTURE": {
      if (!inv) return "NEEDS_REVIEW";
      const overpaid = d.unappliedPaise > 0n;
      await tx.payment.update({
        where: { id: p.id },
        data: { status: "CAPTURED", providerPaymentId: event.paymentId, settledAt: occurred, receivedAt: occurred, unappliedPaise: d.unappliedPaise, ...(overpaid ? { reconciliation: "NEEDS_REVIEW", reconciliationNote: `OVERPAID: ${d.unappliedPaise} paise held as customer advance` } : {}) },
      });
      const paid = inv.paidPaise + d.appliedPaise;
      await tx.invoice.update({ where: { id: inv.id }, data: { paidPaise: paid, ...(["ISSUED", "PARTIALLY_PAID"].includes(inv.status) ? { status: paid + inv.creditedPaise >= inv.totalPaise ? "PAID" : paid > 0n ? "PARTIALLY_PAID" : "ISSUED" } : {}) } });
      await postJournal(tx, { orgId, actor: SYSTEM, event: "PAYMENT_RECEIVED", sourceType: "payment", sourceId: p.id, invoiceId: inv.id, entryDate: occurred, memo: `Online payment for ${inv.number} (${row.provider})`, lines: paymentReceived(p.amountPaise, d.unappliedPaise) });
      await recordAudit(tx, { orgId, actor: SYSTEM, action: "payment.captured", entityType: "payment", entityId: p.id, after: { amountPaise: Number(p.amountPaise), appliedPaise: Number(d.appliedPaise), provider: row.provider, event: row.providerEventId } });
      await tx.$executeRaw`SELECT payment_notify(${p.id}::uuid, ${overpaid ? "payment.needs_review" : "payment.captured"})`;
      if (p.payerOrgId && p.sharedTransactionId) await mirrorToBuyer(tx, orgId, { id: p.id, payerOrgId: p.payerOrgId, sharedTransactionId: p.sharedTransactionId, amountPaise: p.amountPaise, method: p.method, provider: p.provider, providerPaymentId: event.paymentId, invoiceNumber: inv.number }, occurred);
      return "PROCESSED";
    }
  }
}

/**
 * Buyer side of a captured payment, in the SAME transaction: a mirror payment (direction OUT) on the buyer's purchase
 * invoice, its balance and a PAYMENT_MADE journal. Idempotent via payments.counterpartPaymentId (unique).
 */
async function mirrorToBuyer(tx: Tx, sellerOrgId: string, s: { id: string; payerOrgId: string; sharedTransactionId: string; amountPaise: bigint; method: string; provider: string | null; providerPaymentId: string | null; invoiceNumber: string }, at: Date) {
  await applyContext(tx, systemCtx(s.payerOrgId));
  try {
    const existing = await tx.payment.findFirst({ where: { orgId: s.payerOrgId, counterpartPaymentId: s.id }, select: { id: true } });
    if (existing) return;
    const st = await tx.sharedTransaction.findUnique({ where: { id: s.sharedTransactionId }, select: { buyerTransactionId: true } });
    const btx = st?.buyerTransactionId ? await tx.transaction.findFirst({ where: { id: st.buyerTransactionId, orgId: s.payerOrgId }, select: { id: true, invoiceId: true } }) : null;
    if (!btx?.invoiceId) {
      await recordAudit(tx, { orgId: s.payerOrgId, actor: SYSTEM, action: "payment.mirror_missing_invoice", entityType: "shared_transaction", entityId: s.sharedTransactionId });
      return;
    }
    await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${btx.invoiceId}::uuid FOR UPDATE`;
    const inv = await tx.invoice.findUniqueOrThrow({ where: { id: btx.invoiceId }, select: { id: true, totalPaise: true, paidPaise: true, creditedPaise: true, status: true } });
    const open = inv.totalPaise - inv.paidPaise - inv.creditedPaise;
    const applied = s.amountPaise < open ? s.amountPaise : open > 0n ? open : 0n, unapplied = s.amountPaise - applied;
    const m = await tx.payment.create({
      data: {
        orgId: s.payerOrgId, invoiceId: inv.id, transactionId: btx.id, amountPaise: s.amountPaise, method: s.method as never, status: "CAPTURED", provider: s.provider, isManual: false,
        direction: "OUT", reference: s.providerPaymentId, counterpartPaymentId: s.id, settledAt: at, receivedAt: at, unappliedPaise: unapplied,
        reconciliation: unapplied > 0n ? "NEEDS_REVIEW" : "OK", reconciliationNote: unapplied > 0n ? "OVERPAID: excess held as supplier advance" : null, createdBy: SYSTEM.userId,
      },
      select: { id: true },
    });
    const paid = inv.paidPaise + applied;
    await tx.invoice.update({ where: { id: inv.id }, data: { paidPaise: paid, ...(["ISSUED", "PARTIALLY_PAID"].includes(inv.status) ? { status: paid + inv.creditedPaise >= inv.totalPaise ? "PAID" : paid > 0n ? "PARTIALLY_PAID" : "ISSUED" } : {}) } });
    await postJournal(tx, { orgId: s.payerOrgId, actor: SYSTEM, event: "PAYMENT_MADE", sourceType: "payment", sourceId: m.id, invoiceId: inv.id, entryDate: at, memo: `Online payment for ${s.invoiceNumber}`, lines: paymentMade(s.amountPaise, unapplied) });
    await recordAudit(tx, { orgId: s.payerOrgId, actor: SYSTEM, action: "payment.recorded_from_provider", entityType: "payment", entityId: m.id, after: { amountPaise: Number(s.amountPaise) } });
    await applyContext(tx, systemCtx(sellerOrgId));
    await tx.payment.update({ where: { id: s.id }, data: { counterpartPaymentId: m.id } });
  } finally {
    await applyContext(tx, systemCtx(sellerOrgId));
  }
}

// ───────────── Retries and reconciliation ─────────────
export type ReconcileSummary = { retried: number; checked: number; captured: number; expired: number; errors: number };
/** Re-processes failed/stale inbox events, then asks the provider about unfinished orders past their expiry. */
export async function reconcilePayments(provider: PaymentProvider | null = safeProvider()): Promise<ReconcileSummary> {
  const sum: ReconcileSummary = { retried: 0, checked: 0, captured: 0, expired: 0, errors: 0 };
  const due = await withTenant(systemCtx(), (tx) => tx.$queryRaw<{ id: string }[]>`SELECT webhook_due(100) AS id`);
  for (const { id } of due) {
    try { await processInboxEvent(id); sum.retried++; } catch { sum.errors++; }
  }
  if (!provider) return sum;
  const stale = await withTenant(systemCtx(), (tx) => tx.$queryRaw<{ orgId: string; paymentId: string; provider: string; providerOrderId: string; status: string }[]>`SELECT * FROM payments_needing_sync(50)`);
  for (const s of stale.filter((x) => x.provider === provider.id)) {
    sum.checked++;
    const r = await syncOne(provider, s.orgId, s.paymentId, s.providerOrderId).catch(() => "ERROR" as const);
    if (r === "CAPTURED") sum.captured++; else if (r === "EXPIRED") sum.expired++; else if (r === "ERROR") sum.errors++;
  }
  return sum;
}
function safeProvider() { try { return getPaymentProvider(); } catch { return null; } }

/** Looks one order up with the provider (server-to-server, authenticated). Captured payments go through the inbox. */
export async function syncOne(provider: PaymentProvider, orgId: string, paymentId: string, orderId: string): Promise<"CAPTURED" | "AUTHORIZED" | "EXPIRED" | "PENDING" | "ERROR"> {
  let items;
  try { items = await provider.fetchOrderPayments(orderId); }
  catch (e) {
    await withTenant(systemCtx(orgId), async (tx) => {
      const p = await tx.payment.update({ where: { id: paymentId }, data: { syncAttempts: { increment: 1 }, lastSyncedAt: new Date() }, select: { syncAttempts: true } });
      if (p.syncAttempts >= 5) await tx.payment.update({ where: { id: paymentId }, data: { reconciliation: "NEEDS_REVIEW", reconciliationNote: `Provider lookup failing (${e instanceof ProviderError ? e.code : "ERROR"})` } });
    });
    return "ERROR";
  }
  const captured = items.find((i) => i.status === "captured" || i.status === "refunded");
  const pick = captured ?? items.find((i) => i.status === "authorized") ?? items.find((i) => i.status === "failed");
  if (pick) {
    const kind = pick.status === "captured" || pick.status === "refunded" ? "payment.captured" : pick.status === "authorized" ? "payment.authorized" : "payment.failed";
    const r = await receiveEvent({
      provider: provider.id, eventId: `reconcile:${pick.paymentId}:${kind}`, type: `reconcile.${kind}`, kind: "OTHER", orderId, paymentId: pick.paymentId,
      amountPaise: pick.amountPaise, currency: pick.currency, method: null, failureCode: pick.failureCode, failureReason: pick.failureReason, occurredAt: pick.createdAt,
      payload: { source: "provider_api", status: pick.status },
    });
    if (!r.duplicate && r.status === "RECEIVED") await processInboxEvent(r.id).catch(() => undefined);
    if (kind === "payment.captured") return "CAPTURED";
    if (kind === "payment.authorized") return "AUTHORIZED";
  }
  // Nothing captured or authorized: the order expired unpaid. A late capture can still arrive and will be applied.
  return withTenant(systemCtx(orgId), async (tx) => {
    const p = await tx.payment.findFirst({ where: { id: paymentId, orgId }, select: { status: true } });
    if (p && (p.status === "PENDING")) {
      await tx.payment.update({ where: { id: paymentId }, data: { status: "EXPIRED", lastSyncedAt: new Date() } });
      return "EXPIRED" as const;
    }
    await tx.payment.update({ where: { id: paymentId }, data: { lastSyncedAt: new Date() } });
    return "PENDING" as const;
  });
}
