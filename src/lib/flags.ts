export type FeatureFlag =
  "supplierFunding" | "investmentMarketplace" | "externalIntegrityAnchoring";
const VARS: Record<FeatureFlag, string> = {
  supplierFunding: "FEATURE_FUNDING_ENABLED",
  investmentMarketplace: "FEATURE_INVESTMENT_ENABLED",
  externalIntegrityAnchoring: "FEATURE_EXTERNAL_INTEGRITY_ANCHORING",
};
/** Default off. Funding/investment are SIMULATIONS even when on; real activation needs legal/regulatory and provider review. */
export const isEnabled = (flag: FeatureFlag) => process.env[VARS[flag]] === "true";
