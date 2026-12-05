import { writeFileSync } from "node:fs";
import {
  BUSINESS_RESOURCES,
  ORG_RESOURCES,
  ORG_TYPE_RESOURCES,
  ROLE_VERBS,
  AUDITABLE,
  type BusinessPersona,
  type MembershipRole,
  type Resource,
} from "../src/server/security/permissions";

const roles: MembershipRole[] = ["OWNER", "ACCOUNTANT", "STAFF"];
const cell = (v?: readonly string[]) =>
  v?.length ? v.map((x) => x[0].toUpperCase()).join("") : "–";
let md = `# Permission matrix\n\n> Generated from \`src/server/security/permissions.ts\` by \`pnpm docs:permissions\`. Do not edit by hand.\n\nLegend: **R** read, **W** write, **M** manage (approve/resolve/delete/role changes). "–" = denied.\n\n`;
md += `## Business organizations (membership role x resource)\nEffective permission = org type may use the resource AND the role grants the verb. Org-level resources (${ORG_RESOURCES.join(", ")}) apply to every org type.\n`;
for (const t of ["RETAILER", "SUPPLIER", "INDUSTRY"] as BusinessPersona[]) {
  md += `\n### ${t} organization\n\n| Resource | ${roles.join(" | ")} |\n|---|${roles.map(() => "---").join("|")}|\n`;
  for (const res of [...BUSINESS_RESOURCES, ...ORG_RESOURCES]) {
    const usable =
      (ORG_RESOURCES as readonly string[]).includes(res) || ORG_TYPE_RESOURCES[t].includes(res);
    md += `| ${res} | ${roles.map((ro) => (usable ? cell(ROLE_VERBS[ro][res as Resource]) : "n/a")).join(" | ")} |\n`;
  }
}
md += `\n"n/a" = this org type has no such feature.\n\n## Non-member personas\n
| Persona | Access |
|---|---|
| CUSTOMER | Read \`own_invoices\`, \`own_payments\`, \`own_receipts\`, \`own_transactions\` where they are the named customer/payer; \`own_transactions:write\` only to accept or dispute an invoice addressed to them. Nothing else. |
| AUDITOR | Read-only, only for an ACTIVE \`audit_engagement\` (org + period + scopes). Auditable resources: ${AUDITABLE.join(", ")}. Never \`pan\`, \`bank\`, \`members\`. Dated records outside the period are denied. Single write exception: with the \`risk\` scope an auditor may record investigation work on alerts (comments, status, resolution); never business records. |
| ADMIN | Platform actions only: \`platform_users\`, \`platform_orgs\`, \`platform_audit_metadata\`. **No business records**, even if the account also holds a membership. Support access to a tenant must be a separate, explicit, logged grant (not built yet). |

## Sensitive fields
- PAN: \`pan:read\` (Owner, Accountant) returns a masked value; full reveal is a separate audited call. \`pan:write\`/\`bank\` are Owner-only. Everyone else gets no PAN field at all.
- Bank details: Owner only; stored encrypted in a separate table.
- Product purchase price: requires \`purchases:read\`.
`;
writeFileSync("docs/permission-matrix.md", md);
