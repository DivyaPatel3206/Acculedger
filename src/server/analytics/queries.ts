import "server-only";
import type { Tx } from "@/server/db/tenant";
import { accountMovements, monthlyMovements } from "@/server/accounting/ledger.service";
import { CHART } from "@/server/accounting/chart";
import { balances, gstHeads, profitAndLoss } from "@/server/accounting/reports";

/**
 * The analytics data layer. Every figure is an exact database aggregate with a stated definition — never a
 * similarity search or a model output. Callers have already passed assertCan(); every query also filters by orgId
 * and runs under RLS. Money is bigint paise.
 *
 * Definitions (and what is excluded):
 *  - Sales / purchases: accrual, from posted journals (taxable value net of credit notes). Draft invoices are never
 *    posted; voided or cancelled invoices are reversed by journals, so they net to zero automatically.
 *  - Payments received / made ("cash"): payments with status CAPTURED or MANUALLY_RECORDED that are not reversed,
 *    by received date. Pending cheques, failed/expired online attempts, refunds and bounced cheques are excluded.
 *  - Receivables / payables: issued, partly paid invoices — total − credit notes − recorded payments.
 *  - GST: output tax (sales) and input tax (purchases) from journals; indicative, not a return.
 */
export const QUERY_VERSION = "analytics-v1";
export const LIVE = ["ISSUED", "PARTIALLY_PAID", "PAID"] as const;
const SETTLED = ["CAPTURED", "MANUALLY_RECORDED"];
const d = (s: string) => new Date(`${s}T00:00:00Z`);
const sum = (...xs: bigint[]) => xs.reduce((a, b) => a + b, 0n);

export async function ledgerPeriod(tx: Tx, orgId: string, from: string, to: string) {
  const b = balances(await accountMovements(tx, orgId, d(from), d(to)));
  const pl = profitAndLoss(b), g = gstHeads(b);
  return {
    pl, gst: g,
    outputGstPaise: sum(g.output.cgstPaise, g.output.sgstPaise, g.output.igstPaise),
    inputGstPaise: sum(g.input.cgstPaise, g.input.sgstPaise, g.input.igstPaise),
  };
}

export async function cashFlow(tx: Tx, orgId: string, from: string, to: string, tz: string) {
  const rows = await tx.$queryRaw<{ direction: string; method: string; paise: bigint; n: number }[]>`
    SELECT direction, method::text AS method, COALESCE(sum("amountPaise"), 0)::bigint AS paise, count(*)::int AS n
    FROM payments
    WHERE "orgId" = ${orgId}::uuid AND status::text = ANY(${SETTLED}) AND "reversedAt" IS NULL
      AND (COALESCE("receivedAt", "createdAt") AT TIME ZONE ${tz})::date BETWEEN ${from}::date AND ${to}::date
    GROUP BY 1, 2`;
  const by = (dir: string) => rows.filter((r) => r.direction === dir);
  return {
    inPaise: sum(...by("IN").map((r) => r.paise)), inCount: by("IN").reduce((a, r) => a + r.n, 0),
    outPaise: sum(...by("OUT").map((r) => r.paise)), outCount: by("OUT").reduce((a, r) => a + r.n, 0),
    inByMethod: by("IN").map((r) => ({ method: r.method, paise: r.paise, count: r.n })).sort((a, b) => (b.paise > a.paise ? 1 : -1)),
  };
}

export type MonthlyMetric = "sales" | "purchases" | "cash_collected" | "cash_paid" | "output_gst" | "input_gst";
export const METRIC_LABEL: Record<MonthlyMetric, string> = {
  sales: "Net sales (invoiced, excl. GST)", purchases: "Net purchases (invoiced, excl. GST)", cash_collected: "Payments received",
  cash_paid: "Payments made", output_gst: "Output GST", input_gst: "Input GST (potential ITC)",
};
/** One value per month in `months` (YYYY-MM), in paise. */
export async function monthlySeries(tx: Tx, orgId: string, metric: MonthlyMetric, months: readonly string[], tz: string): Promise<bigint[]> {
  if (!months.length) return [];
  const from = `${months[0]}-01`, [ly, lm] = months[months.length - 1].split("-").map(Number);
  const to = new Date(Date.UTC(ly, lm, 0)).toISOString().slice(0, 10);
  const idx = new Map(months.map((m, i) => [m, i])), out = months.map(() => 0n);
  if (metric === "cash_collected" || metric === "cash_paid") {
    const rows = await tx.$queryRaw<{ month: string; paise: bigint }[]>`
      SELECT to_char((COALESCE("receivedAt", "createdAt") AT TIME ZONE ${tz})::date, 'YYYY-MM') AS month, sum("amountPaise")::bigint AS paise
      FROM payments
      WHERE "orgId" = ${orgId}::uuid AND direction = ${metric === "cash_collected" ? "IN" : "OUT"} AND status::text = ANY(${SETTLED}) AND "reversedAt" IS NULL
        AND (COALESCE("receivedAt", "createdAt") AT TIME ZONE ${tz})::date BETWEEN ${from}::date AND ${to}::date
      GROUP BY 1`;
    for (const r of rows) { const i = idx.get(r.month); if (i !== undefined) out[i] += r.paise; }
    return out;
  }
  const codes: Record<string, { code: string; sign: 1n | -1n; dr: boolean }[]> = {
    sales: [{ code: CHART.SALES.code, sign: 1n, dr: false }, { code: CHART.SALES_RETURNS.code, sign: -1n, dr: true }],
    purchases: [{ code: CHART.PURCHASES.code, sign: 1n, dr: true }, { code: CHART.PURCHASE_RETURNS.code, sign: -1n, dr: false }],
    output_gst: [CHART.OUTPUT_CGST, CHART.OUTPUT_SGST, CHART.OUTPUT_IGST].map((a) => ({ code: a.code, sign: 1n as const, dr: false })),
    input_gst: [CHART.INPUT_CGST, CHART.INPUT_SGST, CHART.INPUT_IGST].map((a) => ({ code: a.code, sign: 1n as const, dr: true })),
  };
  const rows: { month: string; code: string; debitPaise: bigint; creditPaise: bigint }[] = await monthlyMovements(tx, orgId, d(from), d(to));
  for (const r of rows) {
    const c = codes[metric].find((x) => x.code === r.code), i = idx.get(r.month);
    if (!c || i === undefined) continue;
    const natural: bigint = c.dr ? r.debitPaise - r.creditPaise : r.creditPaise - r.debitPaise;
    out[i] += c.sign * natural;
  }
  return out;
}

export async function invoiceStats(tx: Tx, orgId: string, from: string, to: string) {
  const r = await tx.$queryRaw<{ kind: string; status: string; n: number; review: number; months: number }[]>`
    SELECT kind::text, status::text, count(*)::int AS n, count(*) FILTER (WHERE "taxReviewRequired")::int AS review,
           count(DISTINCT date_trunc('month', "issueDate"))::int AS months
    FROM invoices WHERE "orgId" = ${orgId}::uuid AND "issueDate" BETWEEN ${from}::date AND ${to}::date GROUP BY 1, 2`;
  const live = (k: string) => r.filter((x) => x.kind === k && (LIVE as readonly string[]).includes(x.status));
  const months = await tx.$queryRaw<{ n: number }[]>`
    SELECT count(DISTINCT date_trunc('month', "issueDate"))::int AS n FROM invoices
    WHERE "orgId" = ${orgId}::uuid AND status::text = ANY(${[...LIVE]}) AND "issueDate" BETWEEN ${from}::date AND ${to}::date`;
  const [unlinked] = await tx.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM invoice_items i JOIN invoices v ON v.id = i."invoiceId"
    WHERE i."orgId" = ${orgId}::uuid AND i."productId" IS NULL AND v.status::text = ANY(${[...LIVE]}) AND v."issueDate" BETWEEN ${from}::date AND ${to}::date`;
  const [unrec] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM payments WHERE "orgId" = ${orgId}::uuid AND reconciliation = 'NEEDS_REVIEW'`;
  return {
    sales: live("SALES").reduce((a, x) => a + x.n, 0), purchases: live("PURCHASE").reduce((a, x) => a + x.n, 0),
    drafts: r.filter((x) => x.status === "DRAFT").reduce((a, x) => a + x.n, 0),
    voided: r.filter((x) => x.status === "VOID" || x.status === "CANCELLED").reduce((a, x) => a + x.n, 0),
    reviewRequired: r.filter((x) => (LIVE as readonly string[]).includes(x.status)).reduce((a, x) => a + x.review, 0),
    monthsWithActivity: months[0]?.n ?? 0, unlinkedItems: unlinked?.n ?? 0, unreconciledPayments: unrec?.n ?? 0,
  };
}

export type Ranked = { key: string; label: string; value: bigint; count: number; href?: string };
export async function topProducts(tx: Tx, orgId: string, kind: "SALES" | "PURCHASE", from: string, to: string, limit = 8): Promise<Ranked[]> {
  const rows = await tx.$queryRaw<{ key: string; label: string; value: bigint; n: number; productId: string | null }[]>`
    SELECT COALESCE(i."productId"::text, lower(trim(i.description))) AS key, COALESCE(max(p.name), max(i.description)) AS label,
           sum(i."taxablePaise")::bigint AS value, count(DISTINCT v.id)::int AS n, max(i."productId"::text) AS "productId"
    FROM invoice_items i JOIN invoices v ON v.id = i."invoiceId" LEFT JOIN products p ON p.id = i."productId"
    WHERE i."orgId" = ${orgId}::uuid AND v.kind::text = ${kind} AND v.status::text = ANY(${[...LIVE]}) AND v."issueDate" BETWEEN ${from}::date AND ${to}::date
    GROUP BY 1 ORDER BY value DESC, label LIMIT ${limit}`;
  return rows.map((r) => ({ key: r.key, label: r.label, value: r.value, count: r.n, href: r.productId ? `/products?product=${r.productId}` : undefined }));
}
export async function topParties(tx: Tx, orgId: string, kind: "SALES" | "PURCHASE", from: string, to: string, limit = 8, nameLike?: string): Promise<Ranked[]> {
  const like = nameLike ? `%${nameLike.replace(/[%_\\]/g, "")}%` : null;
  const rows = kind === "SALES"
    ? await tx.$queryRaw<{ key: string; label: string; value: bigint; n: number; pid: string | null }[]>`
        SELECT COALESCE(v."customerId"::text, lower(COALESCE(v."buyerName", 'unknown'))) AS key, COALESCE(max(c.name), max(v."buyerName"), 'Unknown buyer') AS label,
               sum(v."subtotalPaise")::bigint AS value, count(*)::int AS n, max(v."customerId"::text) AS pid
        FROM invoices v LEFT JOIN customers c ON c.id = v."customerId"
        WHERE v."orgId" = ${orgId}::uuid AND v.kind = 'SALES' AND v.status::text = ANY(${[...LIVE]}) AND v."issueDate" BETWEEN ${from}::date AND ${to}::date
          AND (${like}::text IS NULL OR COALESCE(c.name, v."buyerName", '') ILIKE ${like})
        GROUP BY 1 ORDER BY value DESC, label LIMIT ${limit}`
    : await tx.$queryRaw<{ key: string; label: string; value: bigint; n: number; pid: string | null }[]>`
        SELECT COALESCE(v."supplierId"::text, lower(COALESCE(v."sellerName", 'unknown'))) AS key, COALESCE(max(s.name), max(v."sellerName"), 'Unknown supplier') AS label,
               sum(v."subtotalPaise")::bigint AS value, count(*)::int AS n, max(v."supplierId"::text) AS pid
        FROM invoices v LEFT JOIN suppliers s ON s.id = v."supplierId"
        WHERE v."orgId" = ${orgId}::uuid AND v.kind = 'PURCHASE' AND v.status::text = ANY(${[...LIVE]}) AND v."issueDate" BETWEEN ${from}::date AND ${to}::date
          AND (${like}::text IS NULL OR COALESCE(s.name, v."sellerName", '') ILIKE ${like})
        GROUP BY 1 ORDER BY value DESC, label LIMIT ${limit}`;
  return rows.map((r) => ({ key: r.key, label: r.label, value: r.value, count: r.n, href: r.pid ? `/parties?party=${r.pid}` : undefined }));
}

export type OpenInvoice = { id: string; number: string; party: string; issueDate: string; dueDate: string | null; outstandingPaise: bigint; daysOverdue: number; status: string; href: string };
export async function openInvoices(tx: Tx, orgId: string, kind: "SALES" | "PURCHASE", today: string, opts: { overdueOnly?: boolean; limit?: number } = {}): Promise<OpenInvoice[]> {
  const rows = await tx.$queryRaw<{ id: string; number: string; party: string | null; issueDate: Date; dueDate: Date | null; open: bigint; status: string }[]>`
    SELECT v.id, v.number,
           CASE WHEN v.kind = 'SALES' THEN COALESCE(c.name, v."buyerName") ELSE COALESCE(s.name, v."sellerName") END AS party,
           v."issueDate", v."dueDate", (v."totalPaise" - v."paidPaise" - v."creditedPaise")::bigint AS open, v.status::text AS status
    FROM invoices v LEFT JOIN customers c ON c.id = v."customerId" LEFT JOIN suppliers s ON s.id = v."supplierId"
    WHERE v."orgId" = ${orgId}::uuid AND v.kind::text = ${kind} AND v.status::text IN ('ISSUED', 'PARTIALLY_PAID')
      AND v."totalPaise" - v."paidPaise" - v."creditedPaise" > 0
      AND (${!!opts.overdueOnly} = false OR (v."dueDate" IS NOT NULL AND v."dueDate" < ${today}::date))
    ORDER BY v."dueDate" ASC NULLS LAST, v."issueDate" ASC LIMIT ${opts.limit ?? 50}`;
  const t = Date.parse(`${today}T00:00:00Z`);
  return rows.map((r) => ({
    id: r.id, number: r.number, party: r.party ?? (kind === "SALES" ? "Unknown buyer" : "Unknown supplier"),
    issueDate: r.issueDate.toISOString().slice(0, 10), dueDate: r.dueDate?.toISOString().slice(0, 10) ?? null,
    outstandingPaise: r.open, status: r.status, href: `/${kind === "SALES" ? "sales" : "purchases"}?invoice=${r.id}`,
    daysOverdue: r.dueDate ? Math.max(0, Math.floor((t - r.dueDate.getTime()) / 86_400_000)) : 0,
  }));
}
export async function openTotals(tx: Tx, orgId: string, kind: "SALES" | "PURCHASE", today: string) {
  const [r] = await tx.$queryRaw<{ out: bigint; overdue: bigint; n: number; nOverdue: number }[]>`
    SELECT COALESCE(sum(o), 0)::bigint AS out, COALESCE(sum(o) FILTER (WHERE "dueDate" < ${today}::date), 0)::bigint AS overdue,
           count(*)::int AS n, count(*) FILTER (WHERE "dueDate" < ${today}::date)::int AS "nOverdue"
    FROM (SELECT ("totalPaise" - "paidPaise" - "creditedPaise") AS o, "dueDate" FROM invoices
          WHERE "orgId" = ${orgId}::uuid AND kind::text = ${kind} AND status::text IN ('ISSUED', 'PARTIALLY_PAID')) t WHERE o > 0`;
  return { outstandingPaise: r?.out ?? 0n, overduePaise: r?.overdue ?? 0n, count: r?.n ?? 0, overdueCount: r?.nOverdue ?? 0 };
}

/** Days from issue to the last settling payment, for fully paid sales invoices issued in the range. */
export async function collectionSpeed(tx: Tx, orgId: string, from: string, to: string, tz: string) {
  const [r] = await tx.$queryRaw<{ avg: number | null; n: number; onTime: number; withDue: number }[]>`
    WITH paid AS (
      SELECT v.id, v."issueDate", v."dueDate", max((COALESCE(p."receivedAt", p."createdAt") AT TIME ZONE ${tz})::date) AS paid_on
      FROM invoices v JOIN payments p ON p."invoiceId" = v.id AND p.status::text = ANY(${SETTLED}) AND p."reversedAt" IS NULL
      WHERE v."orgId" = ${orgId}::uuid AND v.kind = 'SALES' AND v.status = 'PAID' AND v."issueDate" BETWEEN ${from}::date AND ${to}::date
      GROUP BY v.id)
    SELECT avg(paid_on - "issueDate")::float8 AS avg, count(*)::int AS n,
           count(*) FILTER (WHERE "dueDate" IS NOT NULL AND paid_on <= "dueDate")::int AS "onTime", count("dueDate")::int AS "withDue"
    FROM paid`;
  return { averageDaysToCollect: r?.avg ?? null, sample: r?.n ?? 0, onTimeShare: r && r.withDue > 0 ? Math.round((r.onTime / r.withDue) * 100) : null };
}
export async function bouncedCheques(tx: Tx, orgId: string, from: string, to: string) {
  const [r] = await tx.$queryRaw<{ n: number }[]>`SELECT count(*)::int AS n FROM cheque_events WHERE "orgId" = ${orgId}::uuid AND "toStatus" = 'BOUNCED' AND "effectiveOn" BETWEEN ${from}::date AND ${to}::date`;
  return r?.n ?? 0;
}

/**
 * Sales-invoice history for the late-payment model (last 3 years, at most 5,000 invoices). settledOn is the date of
 * the last settling payment once payments + credit notes cover the total (falling back to the last update when credit
 * notes alone closed it); null while the invoice is open.
 */
export async function salesPaymentHistory(tx: Tx, orgId: string, today: string, tz: string) {
  const rows = await tx.$queryRaw<{ id: string; key: string; issueDate: Date; dueDate: Date | null; total: bigint; open: boolean; settledOn: Date | null; number: string; party: string | null; outstanding: bigint }[]>`
    SELECT v.id, v.number,
           COALESCE(v."customerId"::text, NULLIF(v."buyerGstin", ''), lower(trim(COALESCE(v."buyerName", '?')))) AS key,
           COALESCE(c.name, NULLIF(trim(v."buyerName"), '')) AS party,
           v."issueDate", v."dueDate", v."totalPaise" AS total,
           (v."totalPaise" - v."paidPaise" - v."creditedPaise")::bigint AS outstanding,
           (v."totalPaise" - v."paidPaise" - v."creditedPaise") > 0 AS open,
           CASE WHEN v."totalPaise" - v."paidPaise" - v."creditedPaise" <= 0 THEN
             COALESCE((SELECT max((COALESCE(p."receivedAt", p."createdAt") AT TIME ZONE ${tz})::date) FROM payments p
                       WHERE p."invoiceId" = v.id AND p.status::text = ANY(${SETTLED}) AND p."reversedAt" IS NULL),
                      (v."updatedAt" AT TIME ZONE ${tz})::date)
           END AS "settledOn"
    FROM invoices v LEFT JOIN customers c ON c.id = v."customerId"
    WHERE v."orgId" = ${orgId}::uuid AND v.kind = 'SALES' AND v.status::text IN ('ISSUED', 'PARTIALLY_PAID', 'PAID')
      AND v."issueDate" >= (${today}::date - interval '3 years')
    ORDER BY v."issueDate" DESC LIMIT 5000`;
  const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
  return rows.map((r) => ({
    id: r.id, number: r.number, party: r.party ?? "Unknown buyer", customerKey: r.key, issueDate: iso(r.issueDate)!, dueDate: iso(r.dueDate),
    totalPaise: r.total, outstandingPaise: r.outstanding, open: r.open, settledOn: iso(r.settledOn),
  }));
}
