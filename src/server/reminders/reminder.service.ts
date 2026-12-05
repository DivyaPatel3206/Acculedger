import "server-only";
import { z } from "zod";
import { getEnv } from "@/lib/env";
import { withTenant } from "@/server/db/tenant";
import { RuleError } from "@/server/db/pg-errors";
import { assertCan, can, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { SYSTEM, systemCtx } from "@/server/auth/system";
import { getEmailAdapter, type EmailAdapter } from "@/server/notifications/email";
import { logWhatsapp, metaCloudWhatsapp, toE164India, type WhatsappAdapter } from "@/server/notifications/whatsapp";
import { DEFAULT_SETTINGS, addDays, localDate, plan, retryDelayMs, type ReminderSettings } from "./plan";

/**
 * Payment reminders for SALES invoices. Rules live in plan.ts; recipients are resolved only inside the database
 * (reminder_prepare): the buyer org's Owners/Accountants, the linked consumer, or a customer email the seller set —
 * minus opt-outs. Enabling automatic reminders is an Owner decision recorded as a standing approval.
 * Runs from /api/jobs/reminders (cron). Idempotent: unique (invoice, rule, due date) + unique deliveries.
 */
export const settingsSchema = z.object({
  enabled: z.boolean(), daysBefore: z.array(z.number().int().min(1).max(30)).max(5), onDueDate: z.boolean(),
  overdueEveryDays: z.number().int().min(1).max(60), overdueMaxCount: z.number().int().min(0).max(12),
  emailEnabled: z.boolean(), inAppEnabled: z.boolean(), whatsappEnabled: z.boolean().default(false),
});
export async function getReminderSettings(actor: Actor, orgId: string) {
  assertCan(actor, "receivables:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) =>
    (await tx.reminderSettings.findUnique({ where: { orgId } })) ?? { orgId, enabled: false, ...DEFAULT_SETTINGS, emailEnabled: true, inAppEnabled: true, whatsappEnabled: false, approvedBy: null, approvedAt: null, updatedAt: null });
}
export async function updateReminderSettings(actor: Actor, orgId: string, input: unknown) {
  const s = settingsSchema.parse(input);
  assertCan(actor, "receivables:write", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const cur = await tx.reminderSettings.findUnique({ where: { orgId } });
    const turningOn = s.enabled && !cur?.enabled;
    // Automatic sending on behalf of the business = a standing approval only the Owner may give.
    if (turningOn && !can(actor, "receivables:manage", { orgId })) throw new RuleError("Only the Owner can switch on automatic reminders.", "23514");
    if (s.whatsappEnabled && !cur?.whatsappEnabled && !can(actor, "receivables:manage", { orgId })) throw new RuleError("Only the Owner can switch on WhatsApp reminders.", "23514");
    const approval = s.enabled ? (turningOn ? { approvedBy: actor.userId, approvedAt: new Date() } : {}) : { approvedBy: cur?.approvedBy ?? null, approvedAt: cur?.approvedAt ?? null };
    const data = { ...s, daysBefore: [...new Set(s.daysBefore)].sort((a, b) => b - a), updatedBy: actor.userId, updatedAt: new Date(), ...approval };
    // Not an upsert: Prisma sends INSERT … ON CONFLICT, and PostgreSQL checks the CHECK constraint on the proposed
    // insert row too, so re-saving settings that are already on (no new approval in `data`) failed
    // reminder_settings_enabled_approved. Update when the row exists, insert otherwise.
    const r = cur ? await tx.reminderSettings.update({ where: { orgId }, data }) : await tx.reminderSettings.create({ data: { orgId, ...data } });
    await recordAudit(tx, { orgId, actor, action: turningOn ? "reminders.enabled" : "reminders.settings_changed", entityType: "reminder_settings", entityId: undefined, after: data });
    return r;
  });
}

export type RunSummary = { orgs: number; scheduled: number; superseded: number; skipped: number; emailsSent: number; emailsFailed: number; inApp: number };
export async function runReminderJob(now = new Date(), email: EmailAdapter | null = safeEmail()): Promise<RunSummary> {
  const today = localDate(now, getEnv().APP_TIMEZONE);
  const sum: RunSummary = { orgs: 0, scheduled: 0, superseded: 0, skipped: 0, emailsSent: 0, emailsFailed: 0, inApp: 0 };
  const orgs = await withTenant(systemCtx(), (tx) => tx.$queryRaw<{ id: string }[]>`SELECT reminder_enabled_orgs() AS id`);
  for (const { id: orgId } of orgs) {
    sum.orgs++;
    const ready = await withTenant(systemCtx(orgId), async (tx) => {
      const st = await tx.reminderSettings.findUnique({ where: { orgId } });
      if (!st?.enabled) return [];
      const settings: ReminderSettings = { daysBefore: st.daysBefore, onDueDate: st.onDueDate, overdueEveryDays: st.overdueEveryDays, overdueMaxCount: st.overdueMaxCount };
      const horizon = addDays(today, -(settings.overdueEveryDays * settings.overdueMaxCount + 3));
      const invoices = await tx.invoice.findMany({
        where: { orgId, kind: "SALES", status: { in: ["ISSUED", "PARTIALLY_PAID"] }, dueDate: { gte: new Date(`${horizon}T00:00:00Z`), lte: new Date(`${addDays(today, 31)}T00:00:00Z`) } },
        select: { id: true, dueDate: true, totalPaise: true, paidPaise: true, creditedPaise: true, sharedAsSeller: { select: { status: true } }, reminders: { select: { kind: true, dueDate: true } } },
      });
      const toSend: string[] = [];
      for (const inv of invoices) {
        const due = inv.dueDate!.toISOString().slice(0, 10), open = inv.totalPaise - inv.paidPaise - inv.creditedPaise;
        const existing = inv.reminders.filter((r) => r.kind && r.dueDate?.toISOString().slice(0, 10) === due).map((r) => r.kind!);
        const p = plan({ today, dueDate: due, outstandingPaise: open, open: true, existingKinds: existing, settings });
        if (!p.send) continue;
        const disputed = inv.sharedAsSeller?.status === "DISPUTED";
        const rows = [
          ...p.supersede.map((r) => ({ kind: r.kind, status: "SKIPPED" as const, skippedReason: "SUPERSEDED" })),
          { kind: p.send.kind, status: disputed ? ("SKIPPED" as const) : ("SCHEDULED" as const), skippedReason: disputed ? "INVOICE_DISPUTED" : null },
        ];
        await tx.paymentReminder.createMany({
          data: rows.map((r) => ({ orgId, invoiceId: inv.id, kind: r.kind, dueDate: inv.dueDate!, outstandingPaise: open, status: r.status, skippedReason: r.skippedReason, scheduledFor: now, channel: "EMAIL+IN_APP", draftBody: `Automatic ${r.kind} reminder`, approvedBy: st.approvedBy })),
          skipDuplicates: true,
        });
        sum.superseded += p.supersede.length;
        if (disputed) { sum.skipped++; continue; }
        const created = await tx.paymentReminder.findFirst({ where: { invoiceId: inv.id, kind: p.send.kind, dueDate: inv.dueDate!, status: "SCHEDULED" }, select: { id: true } });
        if (created) toSend.push(created.id);
      }
      return toSend.map((id) => ({ id, email: st.emailEnabled, inApp: st.inAppEnabled, whatsapp: st.whatsappEnabled }));
    });
    for (const r of ready) {
      sum.scheduled++;
      const out = await dispatch(orgId, r.id, r.email && !!email, r.inApp, email);
      sum.emailsSent += out.sent; sum.emailsFailed += out.failed; sum.inApp += out.inApp;
      if (out.skipped) sum.skipped++;
      else if (r.whatsapp) await sendWhatsappReminder(orgId, r.id, safeWhatsapp());
    }
    // Retry failed email deliveries whose backoff has elapsed.
    const retry = await withTenant(systemCtx(orgId), (tx) => tx.reminderDelivery.findMany({ where: { orgId, channel: "EMAIL", status: "FAILED", nextAttemptAt: { lte: now } }, select: { id: true, reminderId: true }, take: 100 }));
    for (const d of retry) {
      const ok = await sendOne(orgId, d.id, email);
      if (ok) sum.emailsSent++; else sum.emailsFailed++;
    }
  }
  return sum;
}
function safeEmail() { try { return getEmailAdapter(); } catch { return null; } }
export function safeWhatsapp(): WhatsappAdapter | null {
  const e = getEnv();
  if (e.WHATSAPP_PROVIDER === "log" && e.NODE_ENV !== "production") return logWhatsapp;
  if (e.WHATSAPP_PROVIDER === "meta_cloud" && e.WHATSAPP_API_VERSION && e.WHATSAPP_PHONE_NUMBER_ID && e.WHATSAPP_ACCESS_TOKEN && e.WHATSAPP_REMINDER_TEMPLATE)
    return metaCloudWhatsapp({ apiVersion: e.WHATSAPP_API_VERSION, phoneNumberId: e.WHATSAPP_PHONE_NUMBER_ID, accessToken: e.WHATSAPP_ACCESS_TOKEN, timeoutMs: e.PROVIDER_TIMEOUT_MS });
  return null;
}

/**
 * Day 9: WhatsApp copy of a reminder that was just sent, for an off-platform customer whose opt-in the seller
 * recorded, who has a valid Indian mobile number and has not opted out. One attempt per reminder; never throws.
 */
export async function sendWhatsappReminder(orgId: string, reminderId: string, wa: WhatsappAdapter | null) {
  if (!wa) return;
  try {
    const target = await withTenant(systemCtx(orgId), async (tx) => {
      const r = await tx.paymentReminder.findFirst({ where: { id: reminderId, orgId }, select: { dueDate: true, outstandingPaise: true, invoice: { select: { number: true, sellerName: true, status: true, customer: { select: { id: true, phone: true, whatsappOptInAt: true, remindersOptOut: true } } } } } });
      const c = r?.invoice.customer;
      if (!r || !c || !c.whatsappOptInAt || c.remindersOptOut || !["ISSUED", "PARTIALLY_PAID"].includes(r.invoice.status)) return null;
      return { r, c, to: toE164India(c.phone) };
    });
    if (!target) return;
    const { r, c, to } = target;
    const template = getEnv().WHATSAPP_REMINDER_TEMPLATE ?? "payment_reminder";
    const res = to
      ? await wa.send({ to, template, language: getEnv().WHATSAPP_TEMPLATE_LANGUAGE, params: [r.invoice.number, r.invoice.sellerName ?? "your supplier", r.dueDate!.toISOString().slice(0, 10), `₹${(Number(r.outstandingPaise ?? 0n) / 100).toFixed(2)}`] })
      : ({ ok: false, error: "INVALID_NUMBER" } as const);
    await withTenant(systemCtx(orgId), (tx) => tx.whatsappMessage.createMany({
      data: [{ orgId, reminderId, customerId: c.id, toLast4: (to ?? "0000").slice(-4), template, provider: wa.name, status: res.ok ? (wa.live ? "SENT" : "SKIPPED") : "FAILED", providerMessageId: res.ok ? res.messageId : null, error: res.ok ? (wa.live ? null : "LOG_ONLY") : res.error }],
      skipDuplicates: true,
    }));
  } catch (e) { console.error("whatsapp reminder failed", (e as Error).name); }
}

type Prepared = { status: string; queued: { deliveryId: string; email: string }[]; subject?: string; body?: string };
async function dispatch(orgId: string, reminderId: string, emailOn: boolean, inApp: boolean, email: EmailAdapter | null) {
  const prep = await withTenant(systemCtx(orgId), async (tx) => (await tx.$queryRaw<{ r: Prepared }[]>`SELECT reminder_prepare(${reminderId}::uuid, ${emailOn}, ${inApp}) AS r`)[0].r);
  if (prep.status === "SKIPPED") return { sent: 0, failed: 0, inApp: 0, skipped: true };
  let sent = 0, failed = 0;
  for (const q of prep.queued) (await sendOne(orgId, q.deliveryId, email, prep)) ? sent++ : failed++;
  return withTenant(systemCtx(orgId), async (tx) => {
    const inAppCount = await tx.reminderDelivery.count({ where: { reminderId, channel: "IN_APP", status: "SENT" } });
    const anySent = inAppCount > 0 || sent > 0;
    await tx.paymentReminder.update({ where: { id: reminderId }, data: anySent ? { status: "SENT", sentAt: new Date(), updatedAt: new Date() } : { status: "FAILED", updatedAt: new Date() } });
    await recordAudit(tx, { orgId, actor: SYSTEM, action: "reminder.dispatched", entityType: "payment_reminder", entityId: reminderId, after: { emailsSent: sent, emailsFailed: failed, inApp: inAppCount } });
    return { sent, failed, inApp: inAppCount, skipped: false };
  });
}

/** Sends one queued/failed email delivery and records the attempt. Never throws. */
async function sendOne(orgId: string, deliveryId: string, email: EmailAdapter | null, prep?: Prepared): Promise<boolean> {
  return withTenant(systemCtx(orgId), async (tx) => {
    const d = await tx.reminderDelivery.findFirst({ where: { id: deliveryId, orgId, channel: "EMAIL", status: { in: ["QUEUED", "FAILED"] } }, include: { reminder: { select: { kind: true, dueDate: true, outstandingPaise: true, status: true, invoice: { select: { number: true, sellerName: true, status: true, totalPaise: true, paidPaise: true, creditedPaise: true } } } } } });
    if (!d || !d.recipientEmail) return false;
    const inv = d.reminder.invoice;
    // Re-check at send time: a paid or cancelled invoice is never chased.
    if (!["ISSUED", "PARTIALLY_PAID"].includes(inv.status) || inv.totalPaise - inv.paidPaise - inv.creditedPaise <= 0n) {
      await tx.reminderDelivery.update({ where: { id: d.id }, data: { status: "SKIPPED", lastError: "INVOICE_SETTLED" } });
      return false;
    }
    if (!email) {
      await tx.reminderDelivery.update({ where: { id: d.id }, data: { status: "SKIPPED", lastError: "EMAIL_DISABLED" } });
      return false;
    }
    const due = d.reminder.dueDate!.toISOString().slice(0, 10);
    const subject = prep?.subject ?? (d.reminder.kind?.startsWith("OVERDUE") ? "Invoice overdue" : d.reminder.kind === "DUE" ? "Invoice due today" : "Invoice due soon");
    const text = d.recipientKind === "CUSTOMER_EMAIL"
      ? `${subject}: invoice ${inv.number} from ${inv.sellerName ?? "your supplier"} is due on ${due}. Outstanding: ₹${(Number(d.reminder.outstandingPaise ?? 0n) / 100).toFixed(2)}.\n\nIf you have already paid, please ignore this message. To stop these reminders, reply to ${inv.sellerName ?? "the sender"} and ask them to turn reminders off for you.`
      : `${subject}: invoice ${inv.number} from ${inv.sellerName ?? "your supplier"} is due on ${due}.\n\nSign in to AccuLedger to view the balance and pay. You can turn off reminder emails in Notifications.`;
    const attempts = d.attempts + 1;
    try {
      const r = await email.send({ to: d.recipientEmail, subject: `${subject}: ${inv.number}`, text });
      await tx.reminderDelivery.update({ where: { id: d.id }, data: { status: "SENT", attempts, sentAt: new Date(), providerMessageId: r.messageId, lastError: null, nextAttemptAt: null } });
      return true;
    } catch (e) {
      const delay = retryDelayMs(attempts);
      await tx.reminderDelivery.update({ where: { id: d.id }, data: { status: "FAILED", attempts, lastError: ((e as { code?: string }).code ?? (e as Error).name).slice(0, 60), nextAttemptAt: delay === null ? null : new Date(Date.now() + delay) } });
      return false;
    }
  });
}

export async function listReminders(actor: Actor, orgId: string) {
  assertCan(actor, "receivables:read", { orgId });
  return withTenant(ctxFor(actor, orgId), (tx) =>
    tx.paymentReminder.findMany({ where: { orgId, kind: { not: null } }, orderBy: { createdAt: "desc" }, take: 100, include: { invoice: { select: { number: true, buyerName: true } }, deliveries: { select: { channel: true, status: true, attempts: true, lastError: true, recipientKind: true, sentAt: true } } } }));
}
