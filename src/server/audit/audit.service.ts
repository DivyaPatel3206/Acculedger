import "server-only";
import { SYSTEM, systemCtx } from "@/server/auth/system";
import type { Prisma } from "@prisma/client";
import { getEnv } from "@/lib/env";
import { withTenant, type Tx } from "@/server/db/tenant";
import { NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { assertCan, can, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { recordAudit } from "@/server/services/audit.service";
import { localDate } from "@/server/reminders/plan";
import { csvCell } from "@/lib/csv";
import { evaluateAll, RULES, SEVERITY_ORDER, type Finding, type InvoiceFacts, type RuleSetting, type Severity } from "./rules";

/**
 * Audit Intelligence service: loads a BOUNDED set of the organization's records, runs the rules, and keeps alerts
 * in sync. Alerts are never deleted or auto-closed: findings that disappear are marked "no longer detected" and
 * wait for a person to resolve them. Investigation (comments, status, resolution) is open to members with
 * risk:write and to auditors whose engagement includes the "risk" scope.
 */
export const SCAN_WINDOW_DAYS = 400, SCAN_MAX_INVOICES = 3000;
const json = (v: unknown) => JSON.parse(JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x))) as Prisma.InputJsonValue;
const today = () => localDate(new Date(), getEnv().APP_TIMEZONE);
const d10 = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const LEGACY_SEV: Record<string, Severity> = { CRITICAL: "CRITICAL", HIGH: "HIGH", MEDIUM: "MEDIUM", LOW: "LOW", INFO: "INFO" };

export async function loadFacts(tx: Tx, orgId: string, asOf: string) {
  const since = new Date(Date.parse(`${asOf}T00:00:00Z`) - SCAN_WINDOW_DAYS * 86_400_000);
  const rows = await tx.invoice.findMany({
    where: { orgId, OR: [{ issueDate: { gte: since } }, { status: { in: ["ISSUED", "PARTIALLY_PAID"] } }] },
    orderBy: { issueDate: "desc" }, take: SCAN_MAX_INVOICES,
    select: {
      id: true, kind: true, number: true, status: true, issueDate: true, dueDate: true, createdAt: true, sellerName: true, sellerGstin: true, buyerName: true, buyerGstin: true,
      placeOfSupplyState: true, supplyType: true, subtotalPaise: true, cgstPaise: true, sgstPaise: true, igstPaise: true, otherChargesPaise: true, taxPaise: true, totalPaise: true, paidPaise: true, creditedPaise: true,
      customerId: true, supplierId: true, customer: { select: { id: true, name: true, gstin: true } }, supplier: { select: { id: true, name: true, gstin: true } },
      items: { orderBy: { lineNo: "asc" }, select: { lineNo: true, description: true, quantity: true, unitPricePaise: true, discountPaise: true, taxRateBp: true, taxablePaise: true, taxPaise: true, totalPaise: true } },
      payments: { select: { id: true, direction: true, status: true, amountPaise: true, reversedAt: true, reconciliation: true, createdAt: true } },
      sharedAsSeller: { select: { id: true, status: true, snapshot: true, cases: { where: { status: { in: ["OPEN", "AWAITING_BUYER"] } }, select: { id: true, category: true, createdAt: true } } } },
    },
  });
  const now = Date.parse(`${asOf}T00:00:00Z`);
  const facts: InvoiceFacts[] = rows.map((v) => {
    const party = v.kind === "SALES" ? v.customer : v.supplier;
    const name = (v.kind === "SALES" ? v.buyerName : v.sellerName) ?? "Unknown party";
    const gst = v.kind === "SALES" ? v.buyerGstin : v.sellerGstin || null;
    const snapTotal = (v.sharedAsSeller?.snapshot as { totalPaise?: string | number } | null)?.totalPaise;
    return {
      id: v.id, kind: v.kind, number: v.number, status: v.status, issueDate: d10(v.issueDate)!, dueDate: d10(v.dueDate), createdAt: v.createdAt.toISOString(),
      sellerName: v.sellerName, sellerGstin: v.sellerGstin, buyerName: v.buyerName, buyerGstin: v.buyerGstin, placeOfSupplyState: v.placeOfSupplyState, supplyType: v.supplyType,
      subtotalPaise: v.subtotalPaise, cgstPaise: v.cgstPaise, sgstPaise: v.sgstPaise, igstPaise: v.igstPaise, otherChargesPaise: v.otherChargesPaise, taxPaise: v.taxPaise, totalPaise: v.totalPaise,
      paidPaise: v.paidPaise, creditedPaise: v.creditedPaise,
      partyKey: party?.id ?? (gst ? `gstin:${gst}` : `name:${name.trim().toLowerCase()}`), partyLabel: party?.name ?? name, partyGstinOnFile: party?.gstin ?? null, partyId: party?.id ?? null,
      items: v.items.map((x) => ({ ...x, quantity: x.quantity.toString() })),
      payments: v.payments.map((x) => ({ id: x.id, direction: x.direction as "IN" | "OUT", status: x.status, amountPaise: x.amountPaise, reversed: !!x.reversedAt, reconciliation: x.reconciliation ?? null, createdAt: x.createdAt.toISOString() })),
      shared: v.sharedAsSeller ? { id: v.sharedAsSeller.id, status: v.sharedAsSeller.status, snapshotTotalPaise: snapTotal != null && /^\d+$/.test(String(snapTotal)) ? BigInt(String(snapTotal)) : null, openCases: v.sharedAsSeller.cases.map((c) => ({ id: c.id, category: c.category, ageDays: Math.floor((now - c.createdAt.getTime()) / 86_400_000) })) } : null,
    };
  });
  const profile = await tx.businessProfile.findFirst({ where: { orgId }, select: { gstin: true, stateCode: true } });
  const settings = Object.fromEntries((await tx.$queryRaw<{ ruleId: string; enabled: boolean; severity: string | null; params: Record<string, number> }[]>`
    SELECT "ruleId", enabled, severity, params FROM audit_rule_settings WHERE "orgId" = ${orgId}::uuid`).map((s) => [s.ruleId, { enabled: s.enabled, severity: (s.severity as Severity) ?? null, params: s.params } satisfies RuleSetting]));
  return { facts, org: { gstin: profile?.gstin ?? null, stateCode: profile?.stateCode ?? null }, settings, truncated: rows.length === SCAN_MAX_INVOICES };
}

/** Runs all enabled rules and syncs alerts. Only members (risk:write) scan; auditors review. */
export async function runScan(actor: Actor, orgId: string) {
  assertCan(actor, "risk:write", { orgId });
  if (actor.persona === "AUDITOR") throw new RuleError("Auditors review alerts; scans are run by the business.", "42501");
  const t = today();
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const { facts, org, settings, truncated } = await loadFacts(tx, orgId, t);
    const findings = evaluateAll(facts, org, t, settings);
    const r = await syncAlerts(tx, orgId, actor, findings);
    await recordAudit(tx, { orgId, actor, action: "risk.scan_completed", entityType: "organization", entityId: orgId, after: { ...r, invoices: facts.length, truncated, rules: RULES.length } });
    return { ...r, invoices: facts.length, truncated };
  });
}
/**
 * Nightly scan by the scheduled-job system user (Day 9). Same rules and same alert syncing as runScan; the caller
 * (the jobs route) has already authenticated the cron trigger. Returns how many new alerts it created.
 */
export async function runScanAsSystem(orgId: string) {
  const t = today();
  return withTenant(systemCtx(orgId), async (tx) => {
    const { facts, org, settings, truncated } = await loadFacts(tx, orgId, t);
    const findings = evaluateAll(facts, org, t, settings);
    const r = await syncAlerts(tx, orgId, SYSTEM as unknown as Actor, findings);
    await recordAudit(tx, { orgId, actor: SYSTEM as unknown as Actor, action: "risk.scan_completed", entityType: "organization", entityId: orgId, after: { ...r, invoices: facts.length, truncated, rules: RULES.length, scheduled: true } });
    return { ...r, invoices: facts.length, truncated };
  });
}
export async function syncAlerts(tx: Tx, orgId: string, actor: Actor, findings: Finding[]) {
  const existing: { id: string; fingerprint: string | null; status: string; stillDetected: boolean }[] = await tx.riskAlert.findMany({ where: { orgId, fingerprint: { not: null }, ruleId: { not: { startsWith: "LEGACY." } } }, select: { id: true, fingerprint: true, status: true, stillDetected: true } });
  const byFp = new Map(existing.map((e) => [e.fingerprint!, e]));
  let created = 0, redetected = 0, cleared = 0;
  const now = new Date();
  for (const f of findings) {
    const data = {
      severity: f.severity as never, title: f.title.slice(0, 300), detail: f.why.slice(0, 2000), ruleVersion: f.ruleVersion,
      evidence: json({ facts: f.facts, missingEvidence: f.missingEvidence, detection: f.detection, ruleTitle: RULES.find((r) => r.id === f.ruleId)?.title }), affected: json(f.affected), lastSeenAt: now, stillDetected: true,
    };
    const e = byFp.get(f.fingerprint);
    if (!e) {
      const a = await tx.riskAlert.create({ data: { orgId, kind: f.kind, ruleId: f.ruleId, detection: f.detection, fingerprint: f.fingerprint, entityType: f.entity.type, entityId: f.entity.id, ...data }, select: { id: true } });
      await tx.riskAlertEvent.create({ data: { orgId, alertId: a.id, actorUserId: actor.userId, actorPersona: actor.persona, kind: "DETECTED", data: json({ ruleId: f.ruleId, ruleVersion: f.ruleVersion }) } });
      created++;
    } else {
      byFp.delete(f.fingerprint);
      await tx.riskAlert.update({ where: { id: e.id }, data });
      if (!e.stillDetected) { await tx.riskAlertEvent.create({ data: { orgId, alertId: e.id, actorUserId: actor.userId, actorPersona: actor.persona, kind: "REDETECTED" } }); redetected++; }
    }
  }
  for (const e of byFp.values()) if (e.stillDetected) {
    await tx.riskAlert.update({ where: { id: e.id }, data: { stillDetected: false } });
    await tx.riskAlertEvent.create({ data: { orgId, alertId: e.id, actorUserId: actor.userId, actorPersona: actor.persona, kind: "NO_LONGER_DETECTED", body: "The latest scan no longer finds this condition. A person must still resolve the alert." } });
    cleared++;
  }
  return { findings: findings.length, created, redetected, noLongerDetected: cleared };
}

export type AlertFilters = { severity?: string; status?: string; ruleId?: string; detection?: string; from?: string; to?: string; entityId?: string; q?: string };
/** Auditors only see alerts whose invoice falls inside the engagement period (and only with the risk scope). */
function scopeWhere(actor: Actor, orgId: string, f: AlertFilters): Prisma.RiskAlertWhereInput {
  const w: Prisma.RiskAlertWhereInput = { orgId };
  if (f.severity) w.severity = f.severity as never;
  if (f.status) w.status = f.status as never;
  if (f.ruleId) w.ruleId = f.ruleId;
  if (f.detection) w.detection = f.detection;
  if (f.entityId) w.entityId = f.entityId;
  if (f.q) w.title = { contains: f.q.slice(0, 60), mode: "insensitive" };
  if (f.from || f.to) w.detectedAt = { ...(f.from ? { gte: new Date(`${f.from}T00:00:00Z`) } : {}), ...(f.to ? { lte: new Date(`${f.to}T23:59:59Z`) } : {}) };
  return w;
}
async function engagementInvoiceIds(tx: Tx, actor: Actor, orgId: string, ids: string[]) {
  const e = actor.engagement;
  if (actor.persona !== "AUDITOR" || !e) return null;
  const ok = await tx.invoice.findMany({ where: { orgId, id: { in: ids }, issueDate: { gte: e.periodStart, lte: e.periodEnd }, kind: { in: [...(can(actor, "sales:read", { orgId }) ? ["SALES" as const] : []), ...(can(actor, "purchases:read", { orgId }) ? ["PURCHASE" as const] : [])] } }, select: { id: true } });
  return new Set(ok.map((x) => x.id));
}

export async function listAlerts(actor: Actor, orgId: string, f: AlertFilters = {}) {
  assertCan(actor, "risk:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    let rows = await tx.riskAlert.findMany({ where: scopeWhere(actor, orgId, f), orderBy: [{ detectedAt: "desc" }], take: 500,
      select: { id: true, ruleId: true, kind: true, severity: true, status: true, title: true, detection: true, entityType: true, entityId: true, detectedAt: true, lastSeenAt: true, stillDetected: true, assigneeUserId: true, resolutionCode: true, resolvedAt: true } });
    const allowed = await engagementInvoiceIds(tx, actor, orgId, rows.filter((r) => r.entityType === "invoice" && r.entityId).map((r) => r.entityId!));
    if (allowed) rows = rows.filter((r) => r.entityType === "invoice" && r.entityId && allowed.has(r.entityId));
    const counts: Record<string, number> = { CRITICAL: 0, HIGH: 0, MEDIUM: 0, NORMAL: 0 };
    for (const r of rows) if (["OPEN", "INVESTIGATING", "ACKNOWLEDGED"].includes(r.status)) counts[["CRITICAL", "HIGH", "MEDIUM"].includes(r.severity) ? r.severity : "NORMAL"]++;
    rows.sort((a, b) => SEVERITY_ORDER[LEGACY_SEV[a.severity] ?? "INFO"] - SEVERITY_ORDER[LEGACY_SEV[b.severity] ?? "INFO"] || +b.detectedAt - +a.detectedAt);
    return { rows, counts, rules: RULES.map((r) => ({ id: r.id, title: r.title, detection: r.detection })) };
  });
}

/** Everything an investigator needs for one alert, limited to what the actor may read. */
export async function getAlert(actor: Actor, orgId: string, id: string) {
  assertCan(actor, "risk:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const a = await tx.riskAlert.findFirst({ where: { id, orgId } });
    if (!a) throw new NotFoundDbError();
    if (a.entityType === "invoice" && a.entityId) {
      const allowed = await engagementInvoiceIds(tx, actor, orgId, [a.entityId]);
      if (allowed && !allowed.has(a.entityId)) throw new NotFoundDbError();
    } else if (actor.persona === "AUDITOR") throw new NotFoundDbError();
    const events = await tx.riskAlertEvent.findMany({ where: { alertId: id, orgId }, orderBy: { createdAt: "asc" }, take: 200 });
    const explanations = await tx.aiAlertExplanation.findMany({ where: { alertId: id, orgId }, orderBy: { createdAt: "desc" }, take: 5 });
    const userIds = [...new Set([...events.map((e) => e.actorUserId), a.resolvedBy, a.assigneeUserId].filter(Boolean) as string[])];
    const people = userIds.length ? await tx.$queryRaw<{ id: string; name: string }[]>`SELECT id, name FROM users WHERE id = ANY(${userIds}::uuid[])` : [];
    let invoice = null, documents: { id: string; fileName: string; status: string }[] = [];
    if (a.entityType === "invoice" && a.entityId) {
      const v = await tx.invoice.findFirst({ where: { id: a.entityId, orgId }, select: { id: true, kind: true, number: true, status: true, issueDate: true, dueDate: true, sellerName: true, buyerName: true, totalPaise: true, taxPaise: true, paidPaise: true } });
      if (v && can(actor, v.kind === "SALES" ? "sales:read" : "purchases:read", { orgId, date: v.issueDate })) invoice = v;
      if (v && can(actor, "documents:read", { orgId, date: v.issueDate })) documents = await tx.document.findMany({ where: { orgId, invoiceId: v.id }, select: { id: true, fileName: true, status: true } });
    }
    if (actor.persona === "AUDITOR") await recordAudit(tx, { orgId, actor, action: "audit.alert_viewed", entityType: "risk_alert", entityId: id });
    return { alert: a, events, explanations, invoice, documents, people: Object.fromEntries(people.map((p) => [p.id, p.name])), canInvestigate: can(actor, "risk:write", { orgId }) };
  });
}

const NOTE = (s: string) => s.trim().slice(0, 4000);
export async function commentOnAlert(actor: Actor, orgId: string, id: string, body: string) {
  assertCan(actor, "risk:write", { orgId });
  if (NOTE(body).length < 2) throw new RuleError("Write a comment.", "22023");
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    await getAlertGuard(tx, actor, orgId, id);
    await tx.riskAlertEvent.create({ data: { orgId, alertId: id, actorUserId: actor.userId, actorPersona: actor.persona, kind: "COMMENT", body: NOTE(body) } });
    return { ok: true };
  });
}
export type Transition = { to: "INVESTIGATING" | "ACKNOWLEDGED" | "RESOLVED" | "DISMISSED" | "OPEN"; note: string; resolutionCode?: string; assignToMe?: boolean };
export async function changeAlertStatus(actor: Actor, orgId: string, id: string, t: Transition) {
  assertCan(actor, "risk:write", { orgId });
  const closing = t.to === "RESOLVED" || t.to === "DISMISSED";
  if (closing && (!t.resolutionCode || NOTE(t.note).length < 10)) throw new RuleError("Closing an alert needs a resolution code and a note of at least 10 characters.", "23514");
  if (t.to === "DISMISSED" && !["FALSE_POSITIVE", "DUPLICATE_ALERT", "EXPLAINED_BENIGN"].includes(t.resolutionCode ?? "")) throw new RuleError("Dismissal must be a false positive, a duplicate alert or a documented benign explanation.", "23514");
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const a = await getAlertGuard(tx, actor, orgId, id);
    if (["RESOLVED", "DISMISSED"].includes(a.status) && t.to !== "OPEN") throw new RuleError("This alert is closed. Reopen it first.", "23514");
    await tx.riskAlert.update({ where: { id }, data: {
      status: t.to as never, ...(t.assignToMe ? { assigneeUserId: actor.userId } : {}),
      ...(closing ? { resolvedBy: actor.userId, resolvedAt: new Date(), resolutionCode: t.resolutionCode, resolutionNote: NOTE(t.note) } : t.to === "OPEN" ? { resolvedBy: null, resolvedAt: null, resolutionCode: null, resolutionNote: null } : {}),
    } });
    await tx.riskAlertEvent.create({ data: { orgId, alertId: id, actorUserId: actor.userId, actorPersona: actor.persona, kind: "STATUS_CHANGED", fromStatus: a.status, toStatus: t.to, body: NOTE(t.note) || null, data: json({ resolutionCode: t.resolutionCode ?? null }) } });
    return { ok: true };
  });
}
async function getAlertGuard(tx: Tx, actor: Actor, orgId: string, id: string) {
  const a = await tx.riskAlert.findFirst({ where: { id, orgId }, select: { id: true, status: true, entityType: true, entityId: true } });
  if (!a) throw new NotFoundDbError();
  if (actor.persona === "AUDITOR") {
    const allowed = a.entityType === "invoice" && a.entityId ? await engagementInvoiceIds(tx, actor, orgId, [a.entityId]) : new Set<string>();
    if (!allowed || !a.entityId || !allowed.has(a.entityId)) throw new NotFoundDbError();
  }
  return a;
}

/** CSV audit report (alerts in scope with their resolution). Export is itself audited. */
export async function exportAlertReport(actor: Actor, orgId: string, f: AlertFilters = {}) {
  const { rows } = await listAlerts(actor, orgId, f);
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const ids = rows.map((r) => r.id);
    const full = ids.length ? await tx.riskAlert.findMany({ where: { orgId, id: { in: ids } }, select: { id: true, ruleId: true, ruleVersion: true, detection: true, severity: true, status: true, title: true, detail: true, entityType: true, entityId: true, detectedAt: true, resolvedAt: true, resolvedBy: true, resolutionCode: true, resolutionNote: true, evidence: true } }) : [];
    const esc = csvCell;
    const head = ["alert_id", "rule_id", "rule_version", "detection", "severity", "status", "title", "why", "facts", "missing_evidence", "entity_type", "entity_id", "detected_at", "resolved_at", "resolved_by", "resolution_code", "resolution_note"];
    const lines = full.map((a) => {
      const ev = a.evidence as { facts?: { label: string; value: string; expected?: string }[]; missingEvidence?: string[] };
      return [a.id, a.ruleId, a.ruleVersion, a.detection, a.severity, a.status, a.title, a.detail, (ev.facts ?? []).map((x) => `${x.label}: ${x.value}${x.expected ? ` (expected ${x.expected})` : ""}`).join("; "), (ev.missingEvidence ?? []).join("; "), a.entityType, a.entityId, a.detectedAt.toISOString(), a.resolvedAt?.toISOString(), a.resolvedBy, a.resolutionCode, a.resolutionNote].map(esc).join(",");
    });
    await recordAudit(tx, { orgId, actor, action: "audit.report_exported", entityType: "risk_alert", after: { rows: full.length, filters: f } });
    const note = "# AccuLedger audit alert report. Alerts are indicators for review, not findings of fraud. Statistical alerts compare against this business's own history.";
    return `${note}\n${head.join(",")}\n${lines.join("\n")}\n`;
  });
}

export async function saveRuleSetting(actor: Actor, orgId: string, ruleId: string, s: { enabled: boolean; severity?: Severity | null; params?: Record<string, number> }) {
  assertCan(actor, "risk:manage", { orgId });
  const rule = RULES.find((r) => r.id === ruleId);
  if (!rule) throw new NotFoundDbError();
  const params = Object.fromEntries(Object.entries(s.params ?? {}).filter(([k, v]) => k in rule.params && Number.isFinite(v) && v >= 0 && v <= 1_000_000));
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    await tx.$executeRaw`INSERT INTO audit_rule_settings ("orgId", "ruleId", enabled, severity, params, "updatedBy") VALUES (${orgId}::uuid, ${ruleId}, ${s.enabled}, ${s.severity ?? null}, ${JSON.stringify(params)}::jsonb, ${actor.userId}::uuid)
      ON CONFLICT ("orgId", "ruleId") DO UPDATE SET enabled = EXCLUDED.enabled, severity = EXCLUDED.severity, params = EXCLUDED.params, "updatedBy" = EXCLUDED."updatedBy", "updatedAt" = now()`;
    await recordAudit(tx, { orgId, actor, action: "risk.rule_configured", entityType: "audit_rule", entityId: ruleId, after: { enabled: s.enabled, severity: s.severity ?? null, params } });
    return { ok: true };
  });
}
