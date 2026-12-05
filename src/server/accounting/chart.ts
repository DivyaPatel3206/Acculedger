/** System chart of accounts, created per organization on first posting. Codes are stable; names are labels. */
export type AccountType = "ASSET" | "LIABILITY" | "EQUITY" | "INCOME" | "EXPENSE";
export type AccountKey =
  | "BANK" | "AR" | "INPUT_CGST" | "INPUT_SGST" | "INPUT_IGST" | "SUPPLIER_ADVANCES"
  | "AP" | "CUSTOMER_ADVANCES" | "OUTPUT_CGST" | "OUTPUT_SGST" | "OUTPUT_IGST"
  | "SALES" | "SALES_RETURNS" | "PURCHASES" | "PURCHASE_RETURNS";

export const CHART: Record<AccountKey, { code: string; name: string; type: AccountType; /** contra accounts carry the opposite balance */ contra?: true }> = {
  BANK: { code: "1000", name: "Bank and cash (recorded receipts and payments)", type: "ASSET" },
  AR: { code: "1100", name: "Accounts receivable (trade debtors)", type: "ASSET" },
  INPUT_CGST: { code: "1201", name: "Input CGST (potential ITC, eligibility not validated)", type: "ASSET" },
  INPUT_SGST: { code: "1202", name: "Input SGST/UTGST (potential ITC, eligibility not validated)", type: "ASSET" },
  INPUT_IGST: { code: "1203", name: "Input IGST (potential ITC, eligibility not validated)", type: "ASSET" },
  SUPPLIER_ADVANCES: { code: "1300", name: "Advances paid to suppliers (overpayments)", type: "ASSET" },
  AP: { code: "2100", name: "Accounts payable (trade creditors)", type: "LIABILITY" },
  CUSTOMER_ADVANCES: { code: "2300", name: "Advances received from customers (unapplied receipts)", type: "LIABILITY" },
  OUTPUT_CGST: { code: "2201", name: "Output CGST", type: "LIABILITY" },
  OUTPUT_SGST: { code: "2202", name: "Output SGST/UTGST", type: "LIABILITY" },
  OUTPUT_IGST: { code: "2203", name: "Output IGST", type: "LIABILITY" },
  SALES: { code: "4000", name: "Sales (taxable value)", type: "INCOME" },
  SALES_RETURNS: { code: "4100", name: "Sales credit notes and returns", type: "INCOME", contra: true },
  PURCHASES: { code: "5000", name: "Purchases (taxable value, expensed; no inventory valuation)", type: "EXPENSE" },
  PURCHASE_RETURNS: { code: "5100", name: "Purchase credit notes and returns", type: "EXPENSE", contra: true },
};
export const KEY_BY_CODE: Record<string, AccountKey> = Object.fromEntries(Object.entries(CHART).map(([k, v]) => [v.code, k as AccountKey]));
/** Debit-normal accounts: assets, expenses and contra-income. */
export const isDebitNormal = (k: AccountKey) => {
  const a = CHART[k];
  return (a.type === "ASSET" || a.type === "EXPENSE") !== !!a.contra;
};
