import "server-only";
import { getEmailAdapter, type EmailAdapter } from "./email";
import { withTenant } from "@/server/db/tenant";
import type { Actor } from "@/server/security/permissions";

/** Notification rows are created only by the database sync functions (the app role cannot insert them). */
export type Recipient = { userId: string; email: string; name: string };
export type { EmailMessage } from "./email";
/**
 * Optional email for sync notifications (Day 4). Delivery goes through the Day 5 email adapters (email.ts).
 * Emails carry no amounts or line items, only a pointer to sign in, because email is not access-controlled.
 */
export async function emailRecipients(recipients: readonly Recipient[], subject: string, adapter: EmailAdapter | null = safeAdapter()) {
  if (!adapter || recipients.length === 0) return { sent: 0, provider: adapter?.id ?? "none" };
  let sent = 0;
  for (const r of recipients) {
    try {
      await adapter.send({ to: r.email, subject, text: `${subject}\n\nSign in to AccuLedger to review it. This email intentionally contains no invoice details.` });
      sent++;
    } catch { console.error("[email] delivery failed"); }
  }
  return { sent, provider: adapter.id };
}
function safeAdapter() { try { return getEmailAdapter(); } catch { return null; } }

const ctx = (actor: Actor) => ({ userId: actor.userId, orgId: actor.membership?.orgId, mode: "none" as const });
/** The signed-in user's own notifications (RLS: userId = current user). */
export async function listNotifications(actor: Actor, take = 30) {
  return withTenant(ctx(actor), (tx) =>
    tx.notification.findMany({ where: { userId: actor.userId }, orderBy: { createdAt: "desc" }, take: Math.min(take, 100), select: { id: true, kind: true, title: true, body: true, entityType: true, entityId: true, readAt: true, createdAt: true } }));
}
export async function unreadCount(actor: Actor) {
  return withTenant(ctx(actor), (tx) => tx.notification.count({ where: { userId: actor.userId, readAt: null } }));
}
export async function markRead(actor: Actor, id?: string) {
  return withTenant(ctx(actor), (tx) =>
    tx.notification.updateMany({ where: { userId: actor.userId, readAt: null, ...(id ? { id } : {}) }, data: { readAt: new Date() } }));
}

/** The signed-in user's reminder-email preference (opt-out). */
export async function getPreferences(actor: Actor) {
  return withTenant(ctx(actor), async (tx) => (await tx.notificationPreference.findUnique({ where: { userId: actor.userId } })) ?? { userId: actor.userId, reminderEmails: true });
}
export async function setReminderEmails(actor: Actor, on: boolean) {
  return withTenant(ctx(actor), (tx) => tx.notificationPreference.upsert({ where: { userId: actor.userId }, create: { userId: actor.userId, reminderEmails: on }, update: { reminderEmails: on, updatedAt: new Date() } }));
}
