/**
 * Tamper-evidence primitives. Pure.
 *
 * Audit chain (computed in PostgreSQL by trigger, verified there and here):
 *   canonical = JSON array ["acculedger-audit-v1", seq, prevHash, id, orgId, actorUserId, actorPersona, action,
 *                           entityType, entityId, before, after, createdAt(UTC, µs)] as rendered by PostgreSQL jsonb
 *   hash      = sha256(canonical)            (prevHash is inside canonical, so each hash commits to all earlier rows)
 * Merkle batches (sha256-merkle-v1): leaves = entry hashes (hex) in seq order; parent = sha256(left || right) over
 * the raw 32-byte values; an odd node is promoted unchanged. Proofs list sibling hashes bottom-up.
 */
import { createHash } from "node:crypto";

export const GENESIS = "0".repeat(64);
export const sha256Hex = (s: string | Buffer) => createHash("sha256").update(s).digest("hex");
const pair = (a: string, b: string) => createHash("sha256").update(Buffer.from(a, "hex")).update(Buffer.from(b, "hex")).digest("hex");
const isHex = (h: string) => /^[0-9a-f]{64}$/.test(h);

export function merkleRoot(leaves: readonly string[]): string {
  if (!leaves.length) throw new Error("no leaves");
  if (!leaves.every(isHex)) throw new Error("leaves must be sha256 hex");
  let level = [...leaves];
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) next.push(i + 1 < level.length ? pair(level[i], level[i + 1]) : level[i]);
    level = next;
  }
  return level[0];
}
export type ProofStep = { hash: string; side: "left" | "right" };
export function merkleProof(leaves: readonly string[], index: number): ProofStep[] {
  if (index < 0 || index >= leaves.length) throw new Error("index out of range");
  const proof: ProofStep[] = [];
  let level = [...leaves], i = index;
  while (level.length > 1) {
    const sib = i % 2 === 0 ? i + 1 : i - 1;
    if (sib < level.length) proof.push({ hash: level[sib], side: i % 2 === 0 ? "right" : "left" });
    const next: string[] = [];
    for (let k = 0; k < level.length; k += 2) next.push(k + 1 < level.length ? pair(level[k], level[k + 1]) : level[k]);
    level = next; i = Math.floor(i / 2);
  }
  return proof;
}
export const verifyProof = (leaf: string, proof: readonly ProofStep[], root: string) =>
  proof.reduce((h, s) => (s.side === "right" ? pair(h, s.hash) : pair(s.hash, h)), leaf) === root;

export type ChainEntry = { seq: number; prevHash: string; hash: string; canonical: string };
export type ChainCheck = { ok: true; checked: number; head: string } | { ok: false; checked: number; firstBadSeq: number; reason: string };
/**
 * Offline verification of an exported chain segment: canonical text hashes to the stored hash, the canonical text
 * embeds the same seq and prevHash, prevHash links to the previous entry, and seq has no gaps.
 */
export function verifyChain(entries: readonly ChainEntry[], opts: { expectPrev?: string } = {}): ChainCheck {
  let prev = opts.expectPrev ?? (entries[0]?.seq === 1 ? GENESIS : entries[0]?.prevHash);
  for (let k = 0; k < entries.length; k++) {
    const e = entries[k];
    if (k > 0 && e.seq !== entries[k - 1].seq + 1) return { ok: false, checked: k, firstBadSeq: entries[k - 1].seq + 1, reason: "missing entry" };
    let arr: unknown[];
    try { arr = JSON.parse(e.canonical); } catch { return { ok: false, checked: k, firstBadSeq: e.seq, reason: "canonical form unreadable" }; }
    if (!Array.isArray(arr) || arr[0] !== "acculedger-audit-v1" || Number(arr[1]) !== e.seq || arr[2] !== e.prevHash) return { ok: false, checked: k, firstBadSeq: e.seq, reason: "canonical form does not match entry metadata" };
    if (e.prevHash !== prev) return { ok: false, checked: k, firstBadSeq: e.seq, reason: "broken link to previous entry" };
    if (sha256Hex(e.canonical) !== e.hash) return { ok: false, checked: k, firstBadSeq: e.seq, reason: "content does not match its hash" };
    prev = e.hash;
  }
  return { ok: true, checked: entries.length, head: prev ?? GENESIS };
}
