import type { Actor } from "@/server/security/permissions";
/** The organization a request acts on: the member's org, or the auditor's ACTIVE engagement org. */
export const orgOf = (a: Actor): string | null => a.membership?.orgId ?? (a.persona === "AUDITOR" && a.engagement?.status === "ACTIVE" ? a.engagement.orgId : null);
