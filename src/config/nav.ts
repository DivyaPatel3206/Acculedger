import type { FeatureFlag } from "@/lib/flags";

export type NavItem = {
  slug: string;
  label: string;
  group: "Accounts" | "Money" | "Intelligence" | "Assurance" | "Prototypes" | "Admin";
  summary: string;
  planned: string[];
  flag?: FeatureFlag;
};

export const NAV: NavItem[] = [
  {
    slug: "overview",
    label: "Overview",
    group: "Accounts",
    summary: "Main accounts and key balances for the active organization.",
    planned: ["Organization-scoped totals", "Upcoming dues", "Recent activity"],
  },
  {
    slug: "ocr-upload",
    label: "OCR upload & review",
    group: "Accounts",
    summary: "Upload invoices and review extracted fields before saving.",
    planned: ["Private S3 upload", "Extraction review screen", "Human confirmation before posting"],
  },
  {
    slug: "transactions",
    label: "Transactions",
    group: "Accounts",
    summary: "All recorded transactions with filters and status.",
    planned: ["Searchable table", "Status badges", "Append-only history"],
  },
  {
    slug: "ledger",
    label: "Ledger",
    group: "Accounts",
    summary: "Double-entry journals posted from invoices, payments and credit notes.",
    planned: [],
  },
  {
    slug: "notifications",
    label: "Notifications",
    group: "Accounts",
    summary: "Invoices to accept, disputes and resolutions.",
    planned: [],
  },
  {
    slug: "sales",
    label: "Sales & receivables",
    group: "Money",
    summary: "Sales invoices and amounts owed to you.",
    planned: ["Invoice list and creation", "Ageing", "Receipts"],
  },
  {
    slug: "purchases",
    label: "Purchases & payables",
    group: "Money",
    summary: "Purchase bills and amounts you owe.",
    planned: ["Bill list", "Due dates", "Payment scheduling"],
  },
  {
    slug: "products",
    label: "Products & HSN",
    group: "Money",
    summary: "Product catalogue with HSN/SAC codes and tax rates.",
    planned: ["Product CRUD", "HSN lookup (provider TBD)", "Rate rules in basis points"],
  },
  {
    slug: "gst-reports",
    label: "GST & reports",
    group: "Money",
    summary: "GST summaries and financial reports.",
    planned: ["GST summary", "Exportable reports", "Rounding rules tests"],
  },
  {
    slug: "payments",
    label: "Payments & reminders",
    group: "Money",
    summary: "Payment status and overdue reminders.",
    planned: [
      "Razorpay test-mode adapter",
      "Webhook-verified status",
      "Reminder drafts for human approval",
    ],
  },
  {
    slug: "parties",
    label: "Suppliers & customers",
    group: "Money",
    summary: "Directory of counterparties.",
    planned: [
      "Party records",
      "Outstanding balances",
      "Verification state (never mocked as verified)",
    ],
  },
  {
    slug: "insights",
    label: "Insights & forecasts",
    group: "Intelligence",
    summary: "Trends and cash-flow projections.",
    planned: ["Trend charts", "Statistical forecasts with ranges", "Evidence-based recommendations"],
  },
  {
    slug: "assistant",
    label: "AI assistant",
    group: "Intelligence",
    summary:
      "Ask questions about your records. Read-only: answers from your data with citations; never changes records.",
    planned: [
      "Local / open-source model (Ollama or OpenAI-compatible server)",
      "Cited internal records and documents",
      "Read-only tools with per-tool permissions",
    ],
  },
  {
    slug: "audit-intelligence",
    label: "Audit intelligence",
    group: "Assurance",
    summary: "Explainable rule-based alerts, investigation, integrity chain.",
    planned: ["13 transparent rules (deterministic + statistical)", "Advisory AI explanations", "Resolution trail and CSV report"],
  },
  {
    slug: "auditor",
    label: "Auditor dashboard & graph",
    group: "Assurance",
    summary: "Auditor-only, engagement-scoped alert dashboard and transaction graph.",
    planned: ["Engagement scope enforced server-side", "Bounded transaction graph", "Exportable audit report"],
  },
  {
    slug: "passport",
    label: "Transaction passport",
    group: "Assurance",
    summary: "Everything about one transaction, with integrity verification.",
    planned: ["Hash chain + Merkle batches", "Fingerprint per invoice", "External anchoring: not implemented"],
  },
  {
    slug: "funding",
    label: "Ratings & funding (sim)",
    group: "Prototypes",
    summary: "Transparent supplier ratings; simulated funding requests. No real funds.",
    planned: ["Supplier ratings with inputs/history", "Simulated request + review flow"],
    flag: "supplierFunding",
  },
  {
    slug: "investments",
    label: "Investments (sim)",
    group: "Prototypes",
    summary: "Simulated listings, interest and commitments. Not securities; no money moves.",
    planned: ["Risk disclosures", "Mock KYB (labelled)", "Simulated double-entry ledger"],
    flag: "investmentMarketplace",
  },
  {
    slug: "admin",
    label: "Administration",
    group: "Admin",
    summary: "Business profile, users and roles.",
    planned: [
      "Business profile",
      "Membership roles (Owner, Accountant, Staff)",
      "Platform personas kept separate",
    ],
  },
];

export const GROUPS = [
  "Accounts",
  "Money",
  "Intelligence",
  "Assurance",
  "Prototypes",
  "Admin",
] as const;
export const hrefFor = (slug: string) => (slug === "overview" ? "/" : `/${slug}`);
