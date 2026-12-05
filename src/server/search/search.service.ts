import "server-only";
import { withTenant } from "@/server/db/tenant";
import { can, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { hsnIndex } from "@/server/hsn/typeahead.service";
import { search as hsnSearch } from "@/server/hsn/typeahead";
import { matchPlaces, parseQuery, type PlaceHit } from "./query";

/**
 * Search everywhere (design spec, Phase 2). Read-only. Every group is checked against the person's own permissions,
 * and every query runs inside the tenant context, so row-level security limits it to the person's business too.
 * The text is only a bound parameter; nothing is logged.
 */
export type BillHit = { id: string; kind: "SALES" | "PURCHASE"; number: string; party: string | null; totalPaise: string; status: string; dueDate: string | null; overdue: boolean };
export type PartyHit = { id: string; type: "customer" | "supplier"; name: string; gstin: string | null };
export type ProductHit = { id: string; name: string; hsn: string | null; gstRateBp: number };
export type HsnHit = { code: string; description: string };
export type PaymentHit = { id: string; invoiceId: string | null; direction: "IN" | "OUT"; amountPaise: string; method: string; date: string | null };
export type SearchResult = { q: string; places: PlaceHit[]; bills: BillHit[]; parties: PartyHit[]; products: ProductHit[]; payments: PaymentHit[]; hsn: HsnHit[] };

const EMPTY = (q: string): SearchResult => ({ q, places: [], bills: [], parties: [], products: [], payments: [], hsn: [] });
const PER = 5;

export async function searchEverything(actor: Actor, orgId: string, raw: string, today = new Date()): Promise<SearchResult> {
  const q = parseQuery(raw);
  if (!q.text) return EMPTY("");
  const may = (perm: string) => { const [res, verb] = perm.split(":"); return can(actor, `${res}:${verb}` as Parameters<typeof can>[1], { orgId }); };
  const out = EMPTY(q.text);
  out.places = matchPlaces(q.text, may);
  const sales = may("sales:read"), purchases = may("purchases:read");
  const kinds = [sales && "SALES", purchases && "PURCHASE"].filter(Boolean) as string[];
  const day = today.toISOString().slice(0, 10);

  return withTenant(ctxFor(actor, orgId), async (tx) => {
    if (kinds.length && (q.like || q.amountPaise)) {
      const rows = await tx.$queryRaw<{ id: string; kind: "SALES" | "PURCHASE"; number: string; party: string | null; total: bigint; status: string; due: Date | null }[]>`
        SELECT id, kind::text AS kind, number, CASE WHEN kind = 'SALES' THEN "buyerName" ELSE "sellerName" END AS party,
               "totalPaise" AS total, status::text AS status, "dueDate" AS due
          FROM invoices
         WHERE "orgId" = ${orgId}::uuid AND kind::text = ANY(${kinds})
           AND ( (${q.like}::text IS NOT NULL AND (number ILIKE ${q.like} OR "buyerName" ILIKE ${q.like} OR "sellerName" ILIKE ${q.like}))
              OR (${q.amountPaise}::bigint IS NOT NULL AND "totalPaise" = ${q.amountPaise}::bigint) )
         ORDER BY (number ILIKE ${q.text + "%"}) DESC, "issueDate" DESC
         LIMIT ${PER}`;
      out.bills = rows.map((r) => ({ id: r.id, kind: r.kind, number: r.number, party: r.party, totalPaise: r.total.toString(), status: r.status, dueDate: r.due ? r.due.toISOString().slice(0, 10) : null,
        overdue: !!r.due && r.due.toISOString().slice(0, 10) < day && !["PAID", "CANCELLED", "DRAFT"].includes(r.status) }));
    }
    if (may("parties:read") && (q.like || q.gstinPrefix)) {
      const like = q.like ?? "", g = q.gstinPrefix ? `${q.gstinPrefix}%` : null;
      const rows = await tx.$queryRaw<PartyHit[]>`
        (SELECT id, 'customer' AS type, name, gstin FROM customers WHERE "orgId" = ${orgId}::uuid AND (name ILIKE ${like} OR (${g}::text IS NOT NULL AND gstin LIKE ${g})) ORDER BY name LIMIT ${PER})
        UNION ALL
        (SELECT id, 'supplier' AS type, name, gstin FROM suppliers WHERE "orgId" = ${orgId}::uuid AND (name ILIKE ${like} OR (${g}::text IS NOT NULL AND gstin LIKE ${g})) ORDER BY name LIMIT ${PER})`;
      out.parties = rows.slice(0, PER);
    }
    if (may("products:read")) {
      if (q.like || q.hsnPrefix) {
        const like = q.like ?? "", h = q.hsnPrefix ? `${q.hsnPrefix}%` : null;
        const rows = await tx.$queryRaw<{ id: string; name: string; hsn: string | null; rate: number }[]>`
          SELECT p.id, p.name, c.code AS hsn, p."gstRateBp" AS rate FROM products p LEFT JOIN hsn_codes c ON c.id = p."hsnCodeId"
           WHERE p."orgId" = ${orgId}::uuid AND p."isActive" AND (p.name ILIKE ${like} OR p.sku ILIKE ${like} OR (${h}::text IS NOT NULL AND c.code LIKE ${h}))
           ORDER BY p.name LIMIT ${PER}`;
        out.products = rows.map((r) => ({ id: r.id, name: r.name, hsn: r.hsn, gstRateBp: r.rate }));
      }
      if (q.text.length >= 3 || q.hsnPrefix) out.hsn = hsnSearch(await hsnIndex(tx), q.text, 4).map((x) => ({ code: x.code, description: x.description }));
    }
    if (may("payments:read") && (q.amountPaise || q.like)) {
      const rows = await tx.$queryRaw<{ id: string; invoiceId: string | null; direction: "IN" | "OUT"; amount: bigint; method: string; at: Date | null }[]>`
        SELECT id, "invoiceId", direction, "amountPaise" AS amount, method::text AS method, COALESCE("receivedAt", "createdAt") AS at FROM payments
         WHERE "orgId" = ${orgId}::uuid AND "reversedAt" IS NULL
           AND ( (${q.amountPaise}::bigint IS NOT NULL AND abs("amountPaise") = ${q.amountPaise}::bigint)
              OR (${q.like}::text IS NOT NULL AND length(${q.text}) >= 4 AND reference ILIKE ${q.like}) )
         ORDER BY at DESC LIMIT ${PER}`;
      out.payments = rows.map((r) => ({ id: r.id, invoiceId: r.invoiceId, direction: r.direction, amountPaise: (r.amount < 0n ? -r.amount : r.amount).toString(), method: r.method, date: r.at ? r.at.toISOString() : null }));
    }
    return out;
  });
}
