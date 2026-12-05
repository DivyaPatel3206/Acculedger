/**
 * Central authorization. Every service calls assertCan()/can() before touching data.
 * Three independent layers: platform persona -> org-type resource set -> membership role verbs.
 * Docs: docs/permission-matrix.md (generated from this file by `pnpm docs:permissions`).
 */
export type Persona = "INDUSTRY" | "SUPPLIER" | "RETAILER" | "CUSTOMER" | "AUDITOR" | "ADMIN";
export type BusinessPersona = "INDUSTRY" | "SUPPLIER" | "RETAILER";
export type MembershipRole = "OWNER" | "ACCOUNTANT" | "STAFF";
export type Verb = "read" | "write" | "manage";

export const BUSINESS_RESOURCES = [
  "sales",
  "purchases",
  "parties",
  "products",
  "gst",
  "receivables",
  "payables",
  "payments",
  "reports",
  "documents",
  "ledger",
  "disputes",
  "risk", // Day 7: audit alerts, investigation, transaction graph, passports
  "funding", // Day 7: SIMULATED funding requests (disabled by default)
  "investments", // Day 7: SIMULATED investment listings / commitments (disabled by default)
] as const;
export const ORG_RESOURCES = [
  "members",
  "business_profile",
  "pan",
  "bank",
  "audit_log",
  "audit_engagements",
] as const;
export const CUSTOMER_RESOURCES = [
  "own_invoices",
  "own_payments",
  "own_receipts",
  "own_transactions",
] as const;
export const PLATFORM_RESOURCES = [
  "platform_users",
  "platform_orgs",
  "platform_audit_metadata",
] as const;
export type Resource =
  | (typeof BUSINESS_RESOURCES)[number]
  | (typeof ORG_RESOURCES)[number]
  | (typeof CUSTOMER_RESOURCES)[number]
  | (typeof PLATFORM_RESOURCES)[number];
export type Action = `${Resource}:${Verb}`;

/** What each kind of business may use at all (before the member's role is considered). */
export const ORG_TYPE_RESOURCES: Record<BusinessPersona, readonly string[]> = {
  RETAILER: [
    "sales",
    "purchases",
    "parties",
    "products",
    "gst",
    "receivables",
    "payables",
    "payments",
    "reports",
    "documents",
    "ledger",
    "disputes",
    "risk",
    "funding",
    "investments",
  ],
  // Suppliers buy from Industry (INDUSTRY_TO_SUPPLIER), so they need the buyer side too (Day 4).
  SUPPLIER: [
    "sales",
    "purchases",
    "payables",
    "reports",
    "parties",
    "products",
    "gst",
    "receivables",
    "payments",
    "documents",
    "ledger",
    "disputes",
    "risk",
    "funding",
    "investments",
  ],
  INDUSTRY: [
    "sales",
    "parties",
    "products",
    "gst",
    "receivables",
    "payments",
    "reports",
    "documents",
    "ledger",
    "disputes",
    "risk",
    "funding",
    "investments",
  ],
};

const rw = ["read", "write"] as const;
const r = ["read"] as const;
const all = ["read", "write", "manage"] as const;
export const ROLE_VERBS: Record<MembershipRole, Partial<Record<Resource, readonly Verb[]>>> = {
  OWNER: Object.fromEntries([...BUSINESS_RESOURCES, ...ORG_RESOURCES].map((x) => [x, all])),
  ACCOUNTANT: {
    sales: rw,
    purchases: rw,
    parties: rw,
    products: rw,
    gst: rw,
    receivables: rw,
    payables: rw,
    payments: rw,
    reports: r,
    documents: rw,
    ledger: rw,
    disputes: rw,
    risk: rw,
    funding: rw,
    investments: r,
    members: r,
    business_profile: r,
    pan: r,
    audit_log: r,
  },
  STAFF: {
    sales: rw,
    parties: r,
    products: rw,
    documents: rw,
    receivables: r,
    payments: r,
    disputes: r,
    business_profile: r,
  },
};

/** Resources an auditor may ever be granted (read-only). pan/bank/members are never auditable. */
export const AUDITABLE: readonly string[] = [
  "sales",
  "purchases",
  "parties",
  "products",
  "gst",
  "receivables",
  "payables",
  "payments",
  "reports",
  "documents",
  "ledger",
  "disputes",
  "audit_log",
  "business_profile",
  "risk",
];

export type Actor = {
  userId: string;
  persona: Persona;
  membership?: { orgId: string; role: MembershipRole; orgType: BusinessPersona };
  engagement?: {
    orgId: string;
    scopes: string[];
    periodStart: Date;
    periodEnd: Date;
    status: "PENDING" | "ACTIVE" | "REVOKED" | "EXPIRED";
  };
};
export type ResourceRef = { orgId?: string; ownerUserId?: string; date?: Date };

const isBusiness = (p: Persona): p is BusinessPersona =>
  p === "INDUSTRY" || p === "SUPPLIER" || p === "RETAILER";

export function can(actor: Actor, action: Action, ref: ResourceRef = {}): boolean {
  const [resource, verb] = action.split(":") as [Resource, Verb];
  switch (actor.persona) {
    case "ADMIN": // platform operator: no business records, even if the account also holds a membership
      return (PLATFORM_RESOURCES as readonly string[]).includes(resource);
    case "CUSTOMER":
      // Read-only, except accepting/disputing an invoice addressed to them (own_transactions:write).
      return (
        (CUSTOMER_RESOURCES as readonly string[]).includes(resource) &&
        (verb === "read" || (verb === "write" && resource === "own_transactions")) &&
        !!ref.ownerUserId &&
        ref.ownerUserId === actor.userId
      );
    case "AUDITOR": {
      const e = actor.engagement;
      // Auditors are read-only, with one narrow exception: with the "risk" scope they may record investigation
      // work on alerts (comments, status, resolution) — never business records. The database enforces the same rule.
      const investigate = resource === "risk" && verb === "write";
      if (!e || (verb !== "read" && !investigate) || e.status !== "ACTIVE" || !ref.orgId || e.orgId !== ref.orgId)
        return false;
      if (!AUDITABLE.includes(resource) || !e.scopes.includes(resource)) return false;
      const end = new Date(e.periodEnd.getTime() + 86_400_000 - 1);
      return !ref.date || (ref.date >= e.periodStart && ref.date <= end);
    }
    default: {
      if (
        !isBusiness(actor.persona) ||
        !actor.membership ||
        !ref.orgId ||
        actor.membership.orgId !== ref.orgId
      )
        return false;
      const { role, orgType } = actor.membership;
      const orgLevel = (ORG_RESOURCES as readonly string[]).includes(resource);
      if (!orgLevel && !ORG_TYPE_RESOURCES[orgType].includes(resource)) return false;
      return !!ROLE_VERBS[role][resource]?.includes(verb);
    }
  }
}

export class ForbiddenError extends Error {
  constructor(public action: string) {
    super(`Forbidden: ${action}`);
    this.name = "ForbiddenError";
  }
}
export function assertCan(actor: Actor, action: Action, ref: ResourceRef = {}): void {
  if (!can(actor, action, ref)) throw new ForbiddenError(action);
}
