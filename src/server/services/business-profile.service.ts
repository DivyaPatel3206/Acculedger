import "server-only";
import { randomBytes } from "node:crypto";
import { getEnv } from "@/lib/env";
import { businessProfileSchema } from "@/lib/validation/schemas";
import { withTenant, type TenantContext } from "@/server/db/tenant";
import { assertCan, can, type Actor } from "@/server/security/permissions";
import { decryptField, encryptField, last4, maskTail } from "@/server/security/crypto";
import { recordAudit } from "./audit.service";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const newInternalBusinessId = () =>
  "ACL-" + Array.from(randomBytes(8), (b) => CROCKFORD[b % 32]).join("");

export const verificationLabel = (s: string, provider?: string | null, isMock?: boolean) =>
  s === "PROVIDER_VERIFIED" && !isMock
    ? `Verified by ${provider}`
    : s === "MOCK_CHECKED"
      ? "Format check only (not verified)"
      : s === "FAILED"
        ? "Verification failed"
        : "Not verified";

export const ctxFor = (actor: Actor, orgId: string): TenantContext => ({
  userId: actor.userId,
  orgId,
  mode: actor.persona === "AUDITOR" ? "auditor" : "member",
});

/** Returns only the fields the actor is allowed to see. PAN is masked and only for pan:read holders; bank is never included. */
export async function getBusinessProfile(actor: Actor, orgId: string) {
  assertCan(actor, "business_profile:read", { orgId });
  const p = await withTenant(ctxFor(actor, orgId), (tx) =>
    tx.businessProfile.findUnique({ where: { orgId } }),
  );
  if (!p) return null;
  return {
    internalBusinessId: p.internalBusinessId,
    legalName: p.legalName,
    tradeName: p.tradeName,
    businessType: p.businessType,
    gstin: p.gstin,
    addressLine1: p.addressLine1,
    addressLine2: p.addressLine2,
    city: p.city,
    stateCode: p.stateCode,
    pincode: p.pincode,
    contactEmail: p.contactEmail,
    contactPhone: p.contactPhone,
    verification: {
      state: p.verificationState,
      provider: p.verificationProvider,
      isMock: p.verificationIsMock,
      verifiedAt: p.verifiedAt,
      label: verificationLabel(p.verificationState, p.verificationProvider, p.verificationIsMock),
    },
    ...(can(actor, "pan:read", { orgId }) && p.panLast4 ? { panMasked: maskTail(p.panLast4) } : {}),
  };
}

/** Full PAN: separate call, requires pan:read, always audited. */
export async function revealPan(actor: Actor, orgId: string): Promise<string | null> {
  assertCan(actor, "pan:read", { orgId });
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const p = await tx.businessProfile.findUnique({
      where: { orgId },
      select: { panEncrypted: true },
    });
    await recordAudit(tx, {
      orgId,
      actor,
      action: "business_profile.pan_revealed",
      entityType: "business_profile",
    });
    return p?.panEncrypted ? decryptField(p.panEncrypted, getEnv().FIELD_ENCRYPTION_KEY) : null;
  });
}

export async function updateBusinessProfile(actor: Actor, orgId: string, input: unknown) {
  assertCan(actor, "business_profile:write", { orgId });
  const v = businessProfileSchema.parse(input);
  if (v.pan) assertCan(actor, "pan:write", { orgId });
  const { pan, ...rest } = v;
  return withTenant(ctxFor(actor, orgId), async (tx) => {
    const before = await tx.businessProfile.findUniqueOrThrow({ where: { orgId } });
    const gstinChanged = (rest.gstin ?? null) !== before.gstin;
    const after = await tx.businessProfile.update({
      where: { orgId },
      data: {
        ...rest,
        gstin: rest.gstin ?? null,
        ...(pan
          ? { panEncrypted: encryptField(pan, getEnv().FIELD_ENCRYPTION_KEY), panLast4: last4(pan) }
          : {}),
        // A changed GSTIN invalidates any earlier verification.
        ...(gstinChanged
          ? {
              verificationState: "NOT_VERIFIED",
              verificationProvider: null,
              verificationIsMock: false,
              verifiedAt: null,
            }
          : {}),
      },
    });
    // Audit records WHICH fields changed, never PAN/GSTIN/contact values (a GSTIN embeds the PAN).
    const changedFields = (
      [
        "legalName",
        "tradeName",
        "businessType",
        "gstin",
        "addressLine1",
        "addressLine2",
        "city",
        "stateCode",
        "pincode",
        "contactEmail",
        "contactPhone",
      ] as const
    ).filter((k) => (before[k] ?? null) !== (after[k] ?? null));
    if (pan) changedFields.push("pan" as never);
    const safe = (x: typeof before) => ({
      legalName: x.legalName,
      businessType: x.businessType,
      stateCode: x.stateCode,
      verificationState: x.verificationState,
    });
    await recordAudit(tx, {
      orgId,
      actor,
      action: "business_profile.updated",
      entityType: "business_profile",
      entityId: after.id,
      before: safe(before),
      after: { ...safe(after), changedFields },
    });
    return { id: after.id };
  });
}
