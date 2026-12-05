/**
 * Demo data for local development: three sign-in accounts and twelve months of activity, created through the app's
 * own services (upload → OCR review → confirm → journals, sharing, payments, audit scan, forecasts), so every page has
 * consistent data. Everything is fictional: names, GSTINs (valid check digits, not real registrations) and amounts.
 *
 *   pnpm seed:demo                       # password defaults to Demo-Ledger-2026
 *   pnpm seed:demo --password "<yours>"  # at least 10 characters
 *
 * Covers every page: dashboard, sales/purchases with sharing, payments (UPI, bank, cash, cheques cleared and bounced),
 * disputes (one resolved with a credit note, one open), customers and suppliers, products with confirmed HSN codes,
 * reminders, notifications, GST reports, insights and late-payment risk, audit signals, an auditor engagement,
 * a transaction-passport batch, the assistant's knowledge base, and (when the flags are on) funding and investment
 * simulations.
 *
 * Refuses to run in production. Safe to run again: the core year of invoices is created once, and every other section
 * only adds what is missing (so after enabling FEATURE_FUNDING_ENABLED / FEATURE_INVESTMENT_ENABLED or importing the
 * HSN sample, run it again to fill those pages).
 * Uses APP_DATABASE_URL (the same role and row-level security as the app). OCR is replaced by a stub that returns the
 * invoice text the script rendered, so no OCR engine or internet is needed.
 */
import "dotenv/config";
import { createCanvas } from "@napi-rs/canvas";
import { db } from "@/server/db/client";
import { withTenant } from "@/server/db/tenant";
import { resolveActor } from "@/server/auth/actor";
import type { Actor } from "@/server/security/permissions";
import { createOrganization, addMember } from "@/server/services/organization.service";
import { ctxFor } from "@/server/services/business-profile.service";
import { runOcrJob, uploadDocument, type PipelineDeps } from "@/server/services/ocr-pipeline.service";
import { confirmInvoice } from "@/server/services/invoice-review.service";
import { acceptShared, disputeShared, linkBuyerAndShare, previewBuyerLink } from "@/server/sync/sync.service";
import { recordPayment } from "@/server/payments/payment.service";
import { runScan } from "@/server/audit/audit.service";
import { runForecast } from "@/server/analytics/analytics.service";
import { actOnCase } from "@/server/sync/sync.service";
import { recordCash, recordCheque, updateChequeStatus } from "@/server/payments/offline.service";
import { suggestHsn, confirmHsn, searchHsn } from "@/server/hsn/hsn.service";
import { checkGstin } from "@/server/gstin/gstin.service";
import { updateReminderSettings, runReminderJob } from "@/server/reminders/reminder.service";
import { grantEngagement } from "@/server/services/engagement.service";
import { createTask } from "@/server/calendar/calendar.service";
import { addDays as addCalDays, addMonths as addCalMonths } from "@/lib/calendar";
import { localDate as calLocalDate } from "@/server/reminders/plan";
import { createIntegrityBatch } from "@/server/integrity/integrity.service";
import { reindexOrganization } from "@/server/rag/ingest.service";
import { rateSupplierNow, createFundingRequest, submitFundingRequest, createListing, runMockKyb, publishListing, commitToListing } from "@/server/funding/funding.service";
import { AUDITABLE } from "@/server/security/permissions";
import { getEnv } from "@/lib/env";
import { runDailyAlerts } from "@/server/notifications/daily.service";
import { updateAutomationSettings } from "@/server/automation/automation.service";
import { importStatement } from "@/server/automation/bank-statement.service";
import { connectBank, listConnections } from "@/server/automation/bank-connection.service";
import { getStorage } from "@/server/files/storage";
import type { OcrProvider } from "@/server/ocr/types";
import { ACCOUNTANT, AUDITOR, BUYER, CUSTOMERS, ITEMS, ME, MEHTA, OWNER, SUPPLIERS, addDays, gst, int, invoiceText, iso, makeInvoice, pick, rnd, today, type Inv } from "@/server/demo/demo-invoices";

// ───────────── guard and options ─────────────
const args = process.argv.slice(2);
const opt = (k: string) => { const i = args.indexOf(`--${k}`); return i >= 0 ? args[i + 1] : undefined; };
if (process.env.NODE_ENV === "production" || ["production", "preview"].includes(process.env.VERCEL_ENV ?? "")) {
  console.error("seed:demo is for local development only and refuses to run in production or preview.");
  process.exit(1);
}
const PASSWORD = opt("password") ?? "Demo-Ledger-2026";
if (PASSWORD.length < 10) { console.error("--password must be at least 10 characters."); process.exit(1); }

function renderPng(text: string): Buffer {
  const rows = text.split("\n"), c = createCanvas(820, 90 + rows.length * 30), x = c.getContext("2d");
  x.fillStyle = "#ffffff"; x.fillRect(0, 0, c.width, c.height);
  x.fillStyle = "#111111";
  rows.forEach((r, i) => { x.font = i === 0 ? "bold 24px sans-serif" : "18px sans-serif"; x.fillText(r, 40, 50 + i * 30); });
  x.font = "12px sans-serif"; x.fillStyle = "#888888"; x.fillText("AccuLedger demo data: fictional invoice", 40, c.height - 20);
  return c.toBuffer("image/png");
}

let currentText = "";
const stubOcr: OcrProvider = { id: "demo-seed-ocr", recognize: async () => ({ text: currentText, confidence: 0.97, regions: [], width: 820, height: 600 }) };
const deps: PipelineDeps = { storage: getStorage(), ocr: stubOcr };

async function confirmFromText(actor: Actor, orgId: string, inv: Inv, kind: "SALES" | "PURCHASE", counterparty: "RETAILER" | "INDUSTRY") {
  currentText = invoiceText(inv);
  const up = await uploadDocument(actor, orgId, { bytes: renderPng(currentText), name: `${inv.no.replace(/\W+/g, "-")}.png`, declaredMime: "image/png" }, deps);
  await runOcrJob(up.jobId, orgId, actor.userId, deps);
  const result = await withTenant(ctxFor(actor, orgId), (tx) => tx.ocrResult.findFirstOrThrow({ where: { jobId: up.jobId }, select: { id: true } }));
  return confirmInvoice(actor, orgId, result.id, { kind, counterpartyType: counterparty, acknowledgeWarnings: true, expectedVersion: 1 });
}

// ───────────── accounts ─────────────
async function ensureUser(email: string, name: string, persona: "SUPPLIER" | "RETAILER" | "AUDITOR") {
  const existing = await db.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) return { id: existing.id, created: false };
  const { hashPassword } = await import("better-auth/crypto");
  const u = await db.user.create({ data: { name, email, emailVerified: true, persona }, select: { id: true } });
  await db.account.create({ data: { userId: u.id, accountId: u.id, providerId: "credential", password: await hashPassword(PASSWORD) } });
  return { id: u.id, created: true };
}
const profile = (b: typeof ME, email: string) => ({
  legalName: b.legalName, businessType: "PARTNERSHIP", gstin: gst(b.state, b.pan), pan: b.pan,
  addressLine1: b.address, city: b.city, stateCode: b.state, pincode: b.pincode, contactEmail: email, contactPhone: "9876543210",
});
const actorFor = async (userId: string, orgId: string) => {
  const a = await resolveActor(userId, orgId);
  if (!a) throw new Error("could not resolve the demo user");
  return a;
};

type Ctx = { ownerA: Actor; acctA: Actor; buyerA: Actor; orgId: string; buyerOrgId: string };

async function loadExisting(): Promise<Ctx | null> {
  const ids = await Promise.all([OWNER, ACCOUNTANT, BUYER].map((email) => db.user.findUnique({ where: { email }, select: { id: true } })));
  if (ids.some((x) => !x)) return null;
  const [o, a, b] = await Promise.all(ids.map((x) => resolveActor(x!.id)));
  if (!o?.membership || !a?.membership || !b?.membership) return null;
  return { ownerA: o, acctA: a, buyerA: b, orgId: o.membership.orgId, buyerOrgId: b.membership.orgId };
}

async function main() {
  const existing = await loadExisting();
  const ctx = existing ?? (await core());
  if (existing) console.log(`Demo year already created; checking the other sections for ${OWNER}…`);
  await extras(ctx);
  console.log(`
Demo data ready (fictional businesses, GSTINs and amounts).

  Business owner   ${OWNER}
  Accountant       ${ACCOUNTANT}
  Buyer business   ${BUYER}   (Mehta Retail Stores: shared invoices, disputes)
  Auditor          ${AUDITOR}   (read-only engagement on Shree Ganesh Traders)
  Password         ${opt("password") ? "(the one you passed)" : PASSWORD}${existing ? "  (or whatever you used the first time)" : ""}

Open http://localhost:3000/login.`);
}

async function core(): Promise<Ctx> {
  console.log("Creating demo accounts and businesses…");
  const owner = await ensureUser(OWNER, "Demo Owner", "SUPPLIER");
  const acct = await ensureUser(ACCOUNTANT, "Demo Accountant", "SUPPLIER");
  const buyer = await ensureUser(BUYER, "Demo Buyer (Mehta Retail)", "RETAILER");
  const orgId = await createOrganization({ userId: owner.id, persona: "SUPPLIER" }, profile(ME, OWNER));
  const buyerOrgId = await createOrganization({ userId: buyer.id, persona: "RETAILER" }, profile(MEHTA, BUYER));
  const ownerA = await actorFor(owner.id, orgId);
  await addMember(ownerA, orgId, { email: ACCOUNTANT, role: "ACCOUNTANT" });
  const acctA = await actorFor(acct.id, orgId), buyerA = await actorFor(buyer.id, buyerOrgId);
  const me = { name: ME.legalName, gstin: gst(ME.state, ME.pan) };

  // ── sales: ~3–4 a month for 12 months, alternating customers ──
  console.log("Recording sales invoices (this takes a minute or two)…");
  const start = addDays(today, -360);
  const sales: { inv: Inv; id: string; cust: (typeof CUSTOMERS)[number]; sharedId?: string; hash?: string }[] = [];
  let k = 0;
  for (let day = 0; day <= 355; day += int(7, 12)) {
    const cust = CUSTOMERS[k % CUSTOMERS.length];
    const fy = (d: Date) => { const y = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1; return `${String(y).slice(2)}-${String(y + 1).slice(2)}`; };
    const issue = addDays(start, day);
    const growth = 0.8 + (day / 355) * 0.6; // business grows through the year
    const inv = makeInvoice(`SGT/${fy(issue)}/${String(101 + k).padStart(4, "0")}`, issue, me, cust, int(1, 3), growth * (cust.habit === "late" && cust.name.includes("Bharat") ? 1.8 : 1));
    const c = await confirmFromText(ownerA, orgId, inv, "SALES", "RETAILER");
    const row: (typeof sales)[number] = { inv, id: c.invoiceId, cust };
    if (cust.name === MEHTA.legalName) {
      if (c.sync?.status !== "SHARED") {
        const p = await previewBuyerLink(ownerA, orgId, c.invoiceId);
        if (p?.match) await linkBuyerAndShare(ownerA, orgId, c.invoiceId, p.match.orgId);
      }
      const sh = await withTenant(ctxFor(ownerA, orgId), (tx) => tx.sharedTransaction.findUnique({ where: { sellerInvoiceId: c.invoiceId }, select: { id: true, snapshotHash: true } }));
      if (sh) { row.sharedId = sh.id; row.hash = sh.snapshotHash; }
    }
    sales.push(row);
    k++;
    process.stdout.write(".");
  }
  console.log(` ${sales.length} sales invoices.`);

  // ── buyer side: Mehta accepts its invoices, disputes one recent one ──
  const shared = sales.filter((s) => s.sharedId);
  const disputed = new Set(shared.slice(-2).map((s) => s.sharedId));
  for (const s of shared) {
    if (disputed.has(s.sharedId)) {
      await disputeShared(buyerA, s.sharedId!, s.hash!, { category: "QUANTITY_MISMATCH", reason: "Received fewer pieces than invoiced on line 1 (demo dispute).", buyerClaimed: { items: [{ lineNo: 1, quantity: String(Math.max(1, s.inv.lines[0].qty - 5)) }] } }, buyerOrgId);
    } else {
      await acceptShared(buyerA, s.sharedId!, s.hash!, buyerOrgId);
    }
  }

  // ── receipts: each customer has a payment habit, so late-payment risk has something to learn ──
  console.log("Recording customer payments…");
  let paidCount = 0;
  for (const s of sales.slice(0, -1)) { // the disputed (last Mehta) and most recent invoices stay open
    const delay = s.cust.habit === "late" ? int(12, 45) : s.cust.habit === "mixed" ? (rnd() < 0.5 ? int(5, 25) : int(-8, 0)) : int(-12, -1);
    const paidOn = addDays(s.inv.due, delay);
    if (paidOn.getTime() > today.getTime() || disputed.has(s.sharedId)) continue;
    const partial = rnd() < 0.15;
    if (partial) {
      const first = Math.round(s.inv.total * 0.4);
      await recordPayment(ownerA, orgId, { invoiceId: s.id, amountPaise: first, method: "UPI", receivedOn: iso(addDays(paidOn, -10)), reference: `UPI${int(100000, 999999)}${k++}` });
      await recordPayment(ownerA, orgId, { invoiceId: s.id, amountPaise: s.inv.total - first, method: "BANK_TRANSFER", receivedOn: iso(paidOn), reference: `NEFT${int(100000, 999999)}${k++}` });
    } else {
      await recordPayment(ownerA, orgId, { invoiceId: s.id, amountPaise: s.inv.total, method: pick(["UPI", "BANK_TRANSFER"] as const), receivedOn: iso(paidOn), reference: `UTR${int(100000, 999999)}${k++}` });
    }
    paidCount++;
  }
  console.log(`${paidCount} invoices paid.`);

  // ── purchases by the accountant, including two look-alike bills for the audit scan ──
  console.log("Recording purchase bills…");
  const purchases: { inv: Inv; id: string }[] = [];
  let pn = 0;
  for (let day = 5; day <= 355; day += int(16, 24)) {
    const sup = SUPPLIERS[pn % SUPPLIERS.length];
    const inv = makeInvoice(`${sup.name.split(" ")[0].toUpperCase()}/${String(501 + pn)}`, addDays(start, day), sup, me, int(1, 2), 1.4);
    const c = await confirmFromText(acctA, orgId, inv, "PURCHASE", "INDUSTRY");
    purchases.push({ inv, id: c.invoiceId });
    pn++;
    process.stdout.write(".");
  }
  // A second bill from the same supplier with identical lines a few days later (flagged as a possible duplicate).
  const dupBase = purchases[purchases.length - 3];
  const dup: Inv = { ...dupBase.inv, no: `${dupBase.inv.no}-A`, issue: addDays(dupBase.inv.issue, 3), due: addDays(dupBase.inv.due, 3) };
  purchases.push({ inv: dup, id: (await confirmFromText(acctA, orgId, dup, "PURCHASE", "INDUSTRY")).invoiceId });
  console.log(` ${purchases.length} purchase bills.`);
  for (const p of purchases.slice(0, -4)) {
    const paidOn = addDays(p.inv.due, int(-6, 4));
    if (paidOn.getTime() <= today.getTime()) await recordPayment(acctA, orgId, { invoiceId: p.id, amountPaise: p.inv.total, method: "BANK_TRANSFER", receivedOn: iso(paidOn), reference: `RTGS${int(100000, 999999)}${pn++}` });
  }

  // The seed confirmed every bill straight away, so their "ready to check" alerts are already dealt with.
  for (const a of [ownerA, acctA]) {
    await withTenant(ctxFor(a, orgId), (tx) => tx.notification.updateMany({ where: { userId: a.userId, kind: "ocr.ready", readAt: null }, data: { readAt: new Date() } }));
  }
  return { ownerA, acctA, buyerA, orgId, buyerOrgId };
}

/** Each section checks whether its data already exists, so re-running only fills what is missing. */
async function extras({ ownerA, acctA, buyerA, orgId, buyerOrgId }: Ctx) {
  const env = getEnv();
  const step = async (label: string, fn: () => Promise<string | void>) => {
    try { const r = await fn(); console.log(`  ✓ ${label}${r ? `: ${r}` : ""}`); }
    catch (e) { console.warn(`  – ${label} skipped: ${(e as Error).message}`); }
  };
  const asOwner = <T,>(fn: (tx: Parameters<Parameters<typeof withTenant>[1]>[0]) => Promise<T>) => withTenant(ctxFor(ownerA, orgId), fn);
  console.log("Filling the other pages…");

  await step("Customers and suppliers", async () => {
    let added = 0;
    for (const c of CUSTOMERS) {
      const slug = c.name.toLowerCase().replace(/[^a-z]+/g, "");
      const exists = await asOwner((tx) => tx.customer.findFirst({ where: { orgId, gstin: c.gstin }, select: { id: true } }));
      if (exists) continue;
      const onPlatform = c.gstin === gst(MEHTA.state, MEHTA.pan);
      await asOwner((tx) => tx.customer.create({ data: {
        orgId, name: c.name, gstin: c.gstin, stateCode: c.gstin.slice(0, 2), phone: `98${int(10000000, 99999999)}`,
        email: `accounts@${slug}.example`, address: c.gstin.startsWith("27") ? "Mumbai, Maharashtra" : "Surat, Gujarat",
        ...(onPlatform ? { linkedOrgId: buyerOrgId } : { reminderEmail: `accounts@${slug}.example` }),
      } }));
      added++;
    }
    for (const sp of SUPPLIERS) {
      const exists = await asOwner((tx) => tx.supplier.findFirst({ where: { orgId, gstin: sp.gstin }, select: { id: true } }));
      if (exists) continue;
      await asOwner((tx) => tx.supplier.create({ data: { orgId, name: sp.name, gstin: sp.gstin, stateCode: sp.gstin.slice(0, 2), email: `sales@${sp.name.toLowerCase().replace(/[^a-z]+/g, "")}.example`, phone: `97${int(10000000, 99999999)}` } }));
      added++;
    }
    return `${added} added (reminder emails use the reserved .example domain, so nothing is delivered)`;
  });

  await step("GSTIN checks (mock provider)", async () => {
    if (env.GSTIN_PROVIDER !== "mock") return "set GSTIN_PROVIDER=mock in .env to fill these";
    for (const c of CUSTOMERS) await checkGstin(ownerA, orgId, c.gstin, { subject: "CUSTOMER" });
    for (const sp of SUPPLIERS) await checkGstin(ownerA, orgId, sp.gstin, { subject: "SUPPLIER" });
    return `${CUSTOMERS.length + SUPPLIERS.length} checked`;
  });

  await step("Products", async () => {
    let added = 0;
    for (const [i, it] of ITEMS.entries()) {
      const sku = `SGT-${String(i + 1).padStart(3, "0")}`;
      if (await asOwner((tx) => tx.product.findFirst({ where: { orgId, sku }, select: { id: true } }))) continue;
      const sale = Math.round(((it.price[0] + it.price[1]) / 2) * 100);
      await asOwner((tx) => tx.product.create({ data: { orgId, sku, name: it.d, unit: it.d.includes("fabric") ? "MTR" : "NOS", salePricePaise: BigInt(sale), purchasePricePaise: BigInt(Math.round(sale * 0.72)), gstRateBp: it.bp } }));
      added++;
    }
    return `${added} added`;
  });

  await step("HSN suggestions confirmed", async () => {
    const products = await asOwner((tx) => tx.product.findMany({ where: { orgId, hsnConfirmedAt: null }, select: { id: true, name: true } }));
    if (!products.length) return "already done";
    if (!(await searchHsn(ownerA, orgId, "cotton fabric")).master) return "no HSN master yet: run pnpm hsn:import-sample, then pnpm seed:demo again";
    let done = 0;
    for (const p of products) {
      const r = await suggestHsn(ownerA, orgId, { description: `${p.name} for retail sale`, productId: p.id });
      if (!r.candidates.length) continue;
      const want = ITEMS.find((it) => it.d === p.name)?.hsn ?? "";
      const pickC = r.candidates.find((c) => c.code.startsWith(want)) ?? r.candidates[0];
      await confirmHsn(ownerA, orgId, r.suggestionId, pickC.id);
      done++;
    }
    return `${done} of ${products.length} products`;
  });

  await step("Cash and cheque receipts", async () => {
    if (await asOwner((tx) => tx.cheque.count({ where: { orgId } }))) return "already done";
    const open = await asOwner((tx) => tx.invoice.findMany({
      where: { orgId, kind: "SALES", status: { in: ["ISSUED"] }, sharedAsSeller: { is: null } },
      orderBy: { issueDate: "asc" }, take: 3, select: { id: true, number: true, totalPaise: true, issueDate: true },
    }));
    if (open.length < 3) return "not enough unpaid invoices";
    const on = (d: Date, n: number) => iso(new Date(Math.min(addDays(d, n).getTime(), today.getTime())));
    await recordCash(ownerA, orgId, { invoiceId: open[0].id, amountPaise: Number(open[0].totalPaise), receivedOn: on(open[0].issueDate, 20), evidence: `Cash receipt CR-${int(1000, 9999)}` });
    const ok = await recordCheque(ownerA, orgId, { invoiceId: open[1].id, amountPaise: Number(open[1].totalPaise), chequeNumber: String(int(100000, 999999)), bankName: "State Bank of India", chequeDate: on(open[1].issueDate, 25), receivedOn: on(open[1].issueDate, 26), drawerName: "Royal Home Needs" });
    await updateChequeStatus(ownerA, orgId, ok.chequeId, { to: "DEPOSITED", on: on(open[1].issueDate, 27) });
    await updateChequeStatus(ownerA, orgId, ok.chequeId, { to: "CLEARED", on: on(open[1].issueDate, 29), evidence: "Bank statement line" });
    const bad = await recordCheque(ownerA, orgId, { invoiceId: open[2].id, amountPaise: Number(open[2].totalPaise), chequeNumber: String(int(100000, 999999)), bankName: "Bank of Baroda", chequeDate: on(open[2].issueDate, 30), receivedOn: on(open[2].issueDate, 30), drawerName: "Gujarat Packaging Co" });
    await updateChequeStatus(ownerA, orgId, bad.chequeId, { to: "DEPOSITED", on: on(open[2].issueDate, 31) });
    await updateChequeStatus(ownerA, orgId, bad.chequeId, { to: "BOUNCED", on: on(open[2].issueDate, 33), bounceReason: "Funds insufficient (demo)" });
    return "1 cash, 1 cheque cleared, 1 cheque bounced";
  });

  await step("Dispute resolved with a credit note", async () => {
    const open = await asOwner((tx) => tx.discrepancyCase.findMany({ where: { sellerOrgId: orgId, status: "OPEN" }, orderBy: { createdAt: "asc" }, select: { id: true, sharedTransactionId: true } }));
    if (open.length < 2) return "already done";
    const c = open[0];
    const inv = await asOwner((tx) => tx.sharedTransaction.findUnique({ where: { id: c.sharedTransactionId }, select: { sellerInvoice: { select: { items: { orderBy: { lineNo: "asc" }, take: 1, select: { unitPricePaise: true, taxRateBp: true } } } } } }));
    const line = inv?.sellerInvoice?.items[0];
    if (!line) return "invoice lines not found";
    const taxable = Number(line.unitPricePaise) * 5, tax = Math.round((taxable * (line.taxRateBp ?? 0)) / 10000);
    await actOnCase(ownerA, c.id, "COMMENT", { note: "Checked the dispatch slip: 5 pieces were short. Issuing a credit note." }, orgId);
    await actOnCase(ownerA, c.id, "SELLER_CREDIT_NOTE", { taxablePaise: taxable, cgstPaise: Math.round(tax / 2), sgstPaise: tax - Math.round(tax / 2), note: "Credit note for 5 short pieces (demo)." }, orgId);
    await actOnCase(buyerA, c.id, "BUYER_ACCEPT_RESOLUTION", { note: "Credit note received, thank you." }, buyerOrgId);
    return "1 resolved, 1 still open";
  });

  await step("Payment reminders", async () => {
    await updateReminderSettings(ownerA, orgId, { enabled: true, daysBefore: [3], onDueDate: true, overdueEveryDays: 7, overdueMaxCount: 3, emailEnabled: false, inAppEnabled: true });
    const r = await runReminderJob(new Date(), null);
    return `enabled (in-app only); ${r.scheduled} scheduled, ${r.inApp} in-app`;
  });

  await step("Auditor account and engagement", async () => {
    const aud = await ensureUser(AUDITOR, "Demo Auditor (CA)", "AUDITOR");
    const has = await asOwner((tx) => tx.auditEngagement.findFirst({ where: { orgId, auditorUserId: aud.id, status: "ACTIVE" }, select: { id: true } }));
    if (has) return "already active";
    await grantEngagement(ownerA, orgId, { email: AUDITOR, periodStart: iso(addDays(today, -365)), periodEnd: iso(today), scopes: [...AUDITABLE] });
    return `${AUDITOR}, last 12 months, all audit scopes`;
  });

  await step("Audit rule scan", async () => { await runScan(ownerA, orgId); });
  await step("Daily alerts (overdue, late-payment risk, audit, GST dates, monthly summary)", async () => {
    const r = await runDailyAlerts();
    return Object.entries(r.sent).map(([k, n]) => `${n} ${k}`).join(", ") || "nothing due today";
  });
  await step("Forecasts", async () => { for (const m of ["sales", "purchases", "cash_collected"] as const) await runForecast(ownerA, orgId, m, 3); });
  await step("Transaction passport batch", async () => { const b = await createIntegrityBatch(ownerA, orgId); return b ? "sealed" : "nothing new to seal"; });

  await step("Assistant knowledge base", async () => {
    if (!env.RAG_EMBEDDING_PROVIDER && env.RAG_PROVIDER === "none") return "no embedding provider: set RAG_EMBEDDING_PROVIDER=hash (development) or configure Ollama, then use Refresh on /assistant";
    const r = await reindexOrganization(ownerA, orgId);
    return JSON.stringify(r).slice(0, 80);
  });

  await step("Supplier ratings (simulated)", async () => {
    const sups = await asOwner((tx) => tx.supplier.findMany({ where: { orgId }, select: { id: true } }));
    for (const sp of sups) await rateSupplierNow(ownerA, orgId, sp.id);
    return `${sups.length} rated`;
  });

  await step("Funding simulation", async () => {
    if (!env.FEATURE_FUNDING_ENABLED) return "off: set FEATURE_FUNDING_ENABLED=true (development only), then run pnpm seed:demo again";
    if (await asOwner((tx) => tx.fundingRequest.count({ where: { orgId } }))) return "already done";
    const sup = await asOwner((tx) => tx.supplier.findFirst({ where: { orgId }, select: { id: true } }));
    const f = await createFundingRequest(ownerA, orgId, { title: "Working capital for festive stock", amountPaise: 5_00_000_00n, purpose: "Buy fabric ahead of the festive season against confirmed retailer orders (simulation).", supplierId: sup?.id ?? null });
    await submitFundingRequest(ownerA, orgId, f.id);
    return "1 request submitted (simulated, no money moves)";
  });

  await step("Investment simulation", async () => {
    if (!env.FEATURE_INVESTMENT_ENABLED) return "off: set FEATURE_INVESTMENT_ENABLED=true (development only), then run pnpm seed:demo again";
    if (await asOwner((tx) => tx.investmentOpportunity.count({ where: { orgId } }))) return "already done";
    const l = await createListing(ownerA, orgId, {
      title: "Loom upgrade (simulation)", description: "Two new looms to raise fabric output. Simulated listing for demonstration only.",
      targetPaise: 25_00_000_00n, minCommitmentPaise: 25_000_00n, riskDisclosure: "Simulation only: no securities are offered, no money moves, no returns are promised.", closesOn: iso(addDays(today, 45)),
    });
    await runMockKyb(ownerA, orgId, l.id);
    await publishListing(ownerA, orgId, l.id);
    await commitToListing(buyerA, buyerOrgId, { opportunityId: l.id, kind: "INTEREST", amountPaise: null, riskAcknowledged: true });
    await commitToListing(buyerA, buyerOrgId, { opportunityId: l.id, kind: "COMMITMENT", amountPaise: 1_00_000_00n, riskAcknowledged: true });
    return "1 listing published with simulated interest";
  });
  await step("Automation settings (auto-confirm on, limits shown on Administration)", async () => {
    await updateAutomationSettings(ownerA, orgId, { autoConfirmEnabled: true, autoConfirmMaxRupees: 100000, autoConfirmMinConfidencePct: 85, inboxEnabled: false, autoAcceptShared: false, autoAcceptMaxRupees: 50000, autoAcceptMinHistory: 3 });
  });

  await step("Bank statement (sample CSV matched against open invoices)", async () => {
    const open = await asOwner((tx) => tx.invoice.findMany({ where: { orgId, status: { in: ["ISSUED", "PARTIALLY_PAID"] } }, orderBy: { issueDate: "asc" }, take: 6, select: { kind: true, number: true, buyerName: true, sellerName: true, totalPaise: true, paidPaise: true, creditedPaise: true } }));
    const dmy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
    const money = (p: bigint) => (Number(p) / 100).toFixed(2);
    const rows = ["DEMO BANK - account statement (sample data)", "Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.,Closing Balance"];
    let bal = 500000_00n, i = 0;
    for (const inv of open) {
      const due = BigInt(inv.totalPaise) - BigInt(inv.paidPaise) - BigInt(inv.creditedPaise);
      if (due <= 0n) continue;
      const out = inv.kind === "PURCHASE", party = (out ? inv.sellerName : inv.buyerName) ?? "PARTY";
      bal += out ? -due : due;
      rows.push(`${dmy(iso(addDays(today, -(6 - i))))},"${out ? "NEFT DR" : "NEFT CR"}-${party.toUpperCase()}-${inv.number}",DEMO${1000 + i},${out ? money(due) : ""},${out ? "" : money(due)},${money(bal)}`);
      i++;
    }
    rows.push(`${dmy(iso(addDays(today, -1)))},"BANK CHARGES",,${money(236_00n)},,${money(bal - 236_00n)}`);
    const r = await importStatement(acctA, orgId, { fileName: "demo-statement.csv", text: rows.join("\n"), accountLabel: "Demo current account" });
    return r.duplicate ? "already imported" : `${r.lines} rows, ${r.suggested} with a suggested invoice (accept them on Payments → Bank statement)`;
  });
  await step("Connected bank (mock Account Aggregator: sample feed, passbook check)", async () => {
    if (env.ACCOUNT_AGGREGATOR_PROVIDER !== "mock") return "set ACCOUNT_AGGREGATOR_PROVIDER=mock in .env to see this";
    if ((await listConnections(ownerA, orgId)).length) return "already connected";
    await connectBank(ownerA, orgId, { mobile: "9876543210", accountLabel: "Demo current account" });
    return "connected and synced once (entries already in the books are matched automatically)";
  });
  await step("Financial calendar (sample tasks; tax dates are left for you to set)", async () => {
    if (await asOwner((tx) => tx.calendarTask.count({ where: { orgId } }))) return "already added";
    const today = calLocalDate(new Date(), env.APP_TIMEZONE);
    await createTask(ownerA, orgId, { title: "Call Mehta Retail Stores about the disputed bill", kind: "FOLLOW_UP", dueDate: addCalDays(today, 1), recurrence: "NONE" });
    await createTask(ownerA, orgId, { title: "Shop rent", kind: "RECURRING_EXPENSE", dueDate: addCalMonths(`${today.slice(0, 7)}-01`, today.slice(8) > "05" ? 1 : 0, 5), recurrence: "MONTHLY", amountPaise: 18_500_00n, notes: "Sample reminder of an expected expense; it does not record an expense." });
    await createTask(ownerA, orgId, { title: "Month-end passbook check", kind: "RECONCILIATION", dueDate: addCalMonths(`${today.slice(0, 7)}-01`, 0, 28), recurrence: "MONTHLY" });
    return "3 tasks; add GST and other tax dates on the calendar page after checking them";
  });
  void acctA; void BUYER; void acceptShared;
}

main()
  .then(() => process.exit(0))
  .catch((e) => { console.error("\nDemo seed failed:", e instanceof Error ? e.message : e); process.exit(1); });
