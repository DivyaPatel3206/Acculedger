import "server-only";
/**
 * Daily alerts job (Day 9). Run once a day by cron (/api/jobs/daily). For every organization, as the scheduled-job
 * system user bound to that organization:
 *   1. bills that became overdue in the last week          → owners + accountants   (once per invoice)
 *   2. not-yet-due bills with HIGH late-payment risk due    → owners + accountants   (once per invoice)
 *      within 5 days
 *   3. nightly audit rule scan; new signals                 → owners + accountants   (once per day)
 *   4. GST due-date reminders with the indicative estimate  → owners + accountants   (once per month per return)
 *   5. monthly summary of the month just ended              → owners                 (once per month)
 *   6. GSTIN checks (only when a GSTIN provider is configured): customers and suppliers never checked yet, every day;
 *      all saved ones again monthly. Alerts come from checkGstinIn when a GSTIN is inactive.
 *   7. housekeeping (no alert): seal the day's audit entries into a tamper-evidence batch, refresh the assistant's
 *      knowledge base (unchanged sources are skipped), and recompute forecasts on Mondays.
 * Every alert has a dedup key, so running the job twice in a day changes nothing. One organization's failure is
 * recorded and does not stop the others.
 */
import { getEnv } from "@/lib/env";
import { withTenant } from "@/server/db/tenant";
import { systemCtx, SYSTEM } from "@/server/auth/system";
import { localDate } from "@/server/reminders/plan";
import { inr, inrWords } from "@/lib/format";
import { monthlySummary } from "@/lib/moments";
import { accountMovements } from "@/server/accounting/ledger.service";
import { CHART } from "@/server/accounting/chart";
import { balances, gstHeads, profitAndLoss } from "@/server/accounting/reports";
import { indicativeSetOff } from "@/server/tax/gst-engine";
import { salesPaymentHistory } from "@/server/analytics/queries";
import { scoreOpenInvoices } from "@/server/analytics/late-payment";
import { runScanAsSystem } from "@/server/audit/audit.service";
import { checkGstinIn, safeProvider } from "@/server/gstin/gstin.service";
import { createIntegrityBatchIn } from "@/server/integrity/integrity.service";
import { runForecastIn } from "@/server/analytics/analytics.service";
import { reindexIn } from "@/server/rag/ingest.service";
import type { Actor } from "@/server/security/permissions";
import { notifyMembers } from "./notify";
import { OVERDUE_LOOKBACK_DAYS, RISK_LEAD_DAYS, addDays, periodicDue, previousMonth } from "./schedule";

export type DailySummary = { orgs: number; sent: Record<string, number>; failures: { orgId: string; step: string; error: string }[] };
const GSTIN_RECHECK_MAX = 40; // per organization per run; the GSTIN service also rate-limits per hour

export async function runDailyAlerts(now = new Date()): Promise<DailySummary> {
  const tz = getEnv().APP_TIMEZONE;
  const today = localDate(now, tz);
  const due = periodicDue(today);
  const out: DailySummary = { orgs: 0, sent: {}, failures: [] };
  const count = (k: string, n: number) => { out.sent[k] = (out.sent[k] ?? 0) + n; };
  const orgs = await withTenant(systemCtx(), (tx) => tx.$queryRaw<{ orgId: string }[]>`SELECT "orgId" FROM scheduled_orgs ORDER BY "createdAt"`);

  for (const { orgId } of orgs) {
    out.orgs++;
    const step = async (name: string, fn: () => Promise<void>) => {
      try { await fn(); } catch (e) { out.failures.push({ orgId, step: name, error: (e as Error).message.slice(0, 200) }); }
    };

    await step("overdue", () => withTenant(systemCtx(orgId), async (tx) => {
      const rows = await tx.invoice.findMany({
        where: { orgId, kind: "SALES", status: { in: ["ISSUED", "PARTIALLY_PAID"] }, dueDate: { gte: new Date(`${addDays(today, -OVERDUE_LOOKBACK_DAYS)}T00:00:00Z`), lt: new Date(`${today}T00:00:00Z`) } },
        select: { id: true, number: true, buyerName: true, dueDate: true, totalPaise: true, paidPaise: true, creditedPaise: true, customer: { select: { name: true } } },
        take: 200,
      });
      for (const r of rows) {
        const open = r.totalPaise - r.paidPaise - r.creditedPaise;
        if (open <= 0n) continue;
        count("invoice.overdue", await notifyMembers(tx, {
          orgId, kind: "invoice.overdue", entityType: "invoice", entityId: r.id, dedupKey: `overdue:${r.id}`,
          title: `Invoice ${r.number} is overdue`,
          body: `${r.customer?.name ?? r.buyerName ?? "The customer"} still owes ${inr(open)}; it was due on ${r.dueDate!.toISOString().slice(0, 10)}.`,
        }));
      }
    }));

    await step("late_risk", () => withTenant(systemCtx(orgId), async (tx) => {
      const history = await salesPaymentHistory(tx, orgId, today, tz);
      const model = scoreOpenInvoices(history, today);
      const byId = new Map<string, (typeof history)[number]>(history.map((h) => [h.id, h]));
      const soon = addDays(today, RISK_LEAD_DAYS);
      for (const s of model.scored) {
        const h = byId.get(s.id);
        if (!h?.dueDate || s.band !== "HIGH" || h.dueDate > soon) continue;
        count("invoice.late_risk", await notifyMembers(tx, {
          orgId, kind: "invoice.late_risk", entityType: "invoice", entityId: s.id, dedupKey: `risk:${s.id}`,
          title: `Invoice ${h.number} may be paid late`,
          body: `${h.party}, ${inr(h.outstandingPaise)} due ${h.dueDate}: about ${Math.round(s.probability * 100)}% chance of a late payment (${s.reasons[0] ?? "based on past payments"}). A friendly call before the due date can help. This is an estimate, not a judgement of the customer.`,
        }));
      }
    }));

    await step("audit_scan", async () => {
      const r = await runScanAsSystem(orgId);
      if (!r.created) return;
      await withTenant(systemCtx(orgId), async (tx) => {
        count("audit.new_signals", await notifyMembers(tx, {
          orgId, kind: "audit.new_signals", entityType: "organization", entityId: orgId, dedupKey: `audit:${today}`,
          title: `${r.created} new audit signal${r.created === 1 ? "" : "s"} to review`,
          body: "The nightly check found things that look unusual (for example a possible duplicate bill or a tax total that does not add up). They are signals to check, not findings of wrongdoing.",
        }));
      });
    });

    if (due.includes("GSTR1_DUE") || due.includes("GSTR3B_DUE") || due.includes("MONTHLY_SUMMARY")) {
      await step("monthly", () => withTenant(systemCtx(orgId), async (tx) => {
        const pm = previousMonth(today);
        const mv = await accountMovements(tx, orgId, new Date(`${pm.from}T00:00:00Z`), new Date(`${pm.to}T00:00:00Z`));
        if (!mv.length && !due.includes("MONTHLY_SUMMARY")) return; // nothing to file about, no GST nudge
        const b = balances(mv), gst = gstHeads(b), setOff = indicativeSetOff(gst), pl = profitAndLoss(b);
        const net = setOff.netPayablePaise;
        if (due.includes("GSTR1_DUE")) {
          count("gst.due_soon", await notifyMembers(tx, {
            orgId, kind: "gst.due_soon", entityType: "organization", entityId: orgId, dedupKey: `gst:${pm.label}:gstr1`,
            title: `GSTR-1 for ${pm.name} is due by the 11th`,
            body: "Monthly filers report last month's sales in GSTR-1. A draft of the GSTR-1 tables is ready on GST reports → Return drafts; check it before filing. AccuLedger prepares figures; filing is done by you on the GST portal or through your tax professional.",
          }));
        }
        if (due.includes("GSTR3B_DUE")) {
          count("gst.due_soon", await notifyMembers(tx, {
            orgId, kind: "gst.due_soon", entityType: "organization", entityId: orgId, dedupKey: `gst:${pm.label}:gstr3b`,
            title: `GSTR-3B for ${pm.name} is due by the 20th`,
            body: `Indicative net GST payable for ${pm.name}: ${inr(net)} (output tax after potential input tax credit; not validated and not a return). Monthly filers pay and file by the 20th.`,
          }));
        }
        if (due.includes("MONTHLY_SUMMARY")) {
          const all = balances(await accountMovements(tx, orgId));
          const bank = mv.filter((m) => m.code === CHART.BANK.code);
          const cashIn = bank.reduce((a, m) => a + m.debitPaise, 0n), cashOut = bank.reduce((a, m) => a + m.creditPaise, 0n);
          count("summary.monthly", await notifyMembers(tx, {
            orgId, roles: ["OWNER"], kind: "summary.monthly", entityType: "organization", entityId: orgId, dedupKey: `summary:${pm.label}`,
            title: `Your summary for ${pm.name}`,
            // Three sentences, numbers first (design spec, Phase 3). Sales and purchases are before GST; GST is indicative.
            body: monthlySummary({ monthName: pm.name, salesPaise: pl.netSalesPaise, purchasesPaise: pl.netPurchasesPaise, cashInPaise: cashIn, cashOutPaise: cashOut, owedToYouPaise: all.AR, youOwePaise: all.AP, gstPaise: net }, inrWords).join(" "),
          }));
        }
      }));
    }

    await step("gstin", async () => {
      const provider = safeProvider();
      if (!provider) return; // format checks alone cannot tell that a registration was cancelled
      const monthly = due.includes("GSTIN_RECHECK");
      const parties = await withTenant(systemCtx(orgId), async (tx) => {
        const checked = new Set((await tx.gstinVerification.findMany({ where: { orgId, provider: provider.id }, select: { gstin: true }, distinct: ["gstin"], take: 5000 })).map((v) => v.gstin));
        const all = [
          ...(await tx.customer.findMany({ where: { orgId, gstin: { not: null } }, select: { gstin: true }, take: 2000 })).map((c) => ({ gstin: c.gstin!, subject: "CUSTOMER" as const })),
          ...(await tx.supplier.findMany({ where: { orgId, gstin: { not: null } }, select: { gstin: true }, take: 2000 })).map((p) => ({ gstin: p.gstin!, subject: "SUPPLIER" as const })),
        ];
        return (monthly ? all : all.filter((p) => !checked.has(p.gstin))).slice(0, GSTIN_RECHECK_MAX);
      });
      for (const p of parties) {
        await checkGstinIn(systemCtx(orgId), SYSTEM, orgId, p.gstin, { subject: p.subject, force: monthly }, provider, now);
        count("gstin.checked", 1);
      }
    });

    await step("bank_sync", async () => {
      const { syncAllConnections } = await import("@/server/automation/bank-connection.service");
      const r = await syncAllConnections(orgId, now);
      count("bank.entries", r.imported); count("bank.reconciled", r.reconciled);
    });
    await step("shared_accept", async () => {
      const { autoAcceptSharedFor } = await import("@/server/automation/shared-accept.service");
      count("shared.auto_accepted", await autoAcceptSharedFor(orgId, now));
    });
    await step("seal", async () => {
      try { await createIntegrityBatchIn(systemCtx(orgId), SYSTEM as unknown as Actor, orgId); count("integrity.sealed", 1); }
      catch (e) { if (!/No new audit entries/.test((e as Error).message)) throw e; }
    });
    await step("knowledge", async () => {
      const r = await reindexIn({ ...systemCtx(orgId), orgId }, SYSTEM as unknown as Actor, orgId);
      count("knowledge.refreshed", r.total - (r.failed ?? 0));
    });
    if (new Date(`${today}T00:00:00Z`).getUTCDay() === 1) {
      await step("forecasts", async () => {
        for (const m of ["sales", "purchases", "cash_collected"] as const) await runForecastIn(systemCtx(orgId), SYSTEM.userId, orgId, m, 3);
        count("forecasts.refreshed", 3);
      });
    }
  }
  return out;
}
