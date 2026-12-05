import "server-only";
import { withTenant, type Tx } from "@/server/db/tenant";
import { assertCan, type Actor } from "@/server/security/permissions";
import { ctxFor } from "@/server/services/business-profile.service";
import { buildIndex, search, type HsnHit, type HsnIndex } from "./typeahead";

/**
 * One in-memory index per server process, rebuilt when the HSN master changes (new import or retirements).
 * The version check is a single small query, run at most once a minute; the index itself (≈20k codes) builds in
 * tens of milliseconds and then every keystroke is two binary searches per word.
 */
let cache: { key: string; index: HsnIndex; checkedAt: number } | null = null;
let building: Promise<HsnIndex> | null = null;

async function masterKey(tx: Tx): Promise<string> {
  const [r] = await tx.$queryRaw<{ k: string }[]>`
    SELECT concat_ws(':', (SELECT count(*) FROM hsn_codes WHERE status = 'ACTIVE'), (SELECT max("createdAt") FROM hsn_import_batches), (SELECT max("updatedAt") FROM hsn_codes)) AS k`;
  return r?.k ?? "";
}

export async function hsnIndex(tx: Tx, now = Date.now()): Promise<HsnIndex> {
  if (cache && now - cache.checkedAt < 60_000) return cache.index;
  const key = await masterKey(tx);
  if (cache && cache.key === key) { cache.checkedAt = now; return cache.index; }
  building ??= (async () => {
    const rows = await tx.hsnCode.findMany({ where: { status: "ACTIVE" }, select: { id: true, code: true, description: true, kind: true } });
    return buildIndex(rows.map((r) => ({ ...r, kind: r.kind === "SAC" ? ("SAC" as const) : ("HSN" as const) })));
  })();
  try {
    const index = await building;
    cache = { key, index, checkedAt: now };
    return index;
  } finally { building = null; }
}

export async function hsnTypeahead(actor: Actor, orgId: string, q: string, limit = 15): Promise<{ hits: HsnHit[]; size: number }> {
  assertCan(actor, "products:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const index = await hsnIndex(tx);
    return { hits: search(index, q, Math.min(Math.max(limit, 1), 30)), size: index.size };
  });
}
