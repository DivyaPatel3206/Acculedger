import { gstinChecksumOk } from "@/lib/validation/india";

/**
 * Onboarding (design spec, step 2): what a GSTIN alone tells us, before any registry check.
 * Characters 1–2 are the state code, 3–12 the PAN, and the PAN's 4th letter the kind of holder
 * (P person, F firm or LLP, C company, H HUF, A AOP, T trust, B BOI, L local authority, J juridical person, G government).
 * The business type is only a starting guess the person can change: a firm may be a partnership or an LLP, and a
 * company may be private or public.
 */
export const GST_STATES: Record<string, string> = {
  "01": "Jammu and Kashmir", "02": "Himachal Pradesh", "03": "Punjab", "04": "Chandigarh", "05": "Uttarakhand", "06": "Haryana",
  "07": "Delhi", "08": "Rajasthan", "09": "Uttar Pradesh", "10": "Bihar", "11": "Sikkim", "12": "Arunachal Pradesh", "13": "Nagaland",
  "14": "Manipur", "15": "Mizoram", "16": "Tripura", "17": "Meghalaya", "18": "Assam", "19": "West Bengal", "20": "Jharkhand",
  "21": "Odisha", "22": "Chhattisgarh", "23": "Madhya Pradesh", "24": "Gujarat", "25": "Daman and Diu", "26": "Dadra and Nagar Haveli and Daman and Diu",
  "27": "Maharashtra", "28": "Andhra Pradesh (before 2018)", "29": "Karnataka", "30": "Goa", "31": "Lakshadweep", "32": "Kerala", "33": "Tamil Nadu",
  "34": "Puducherry", "35": "Andaman and Nicobar Islands", "36": "Telangana", "37": "Andhra Pradesh", "38": "Ladakh", "97": "Other Territory", "99": "Centre Jurisdiction",
};
export type GstinGuess = { gstin: string; valid: boolean; stateCode: string; stateName: string | null; pan: string; holder: string; businessType: "PROPRIETORSHIP" | "PARTNERSHIP" | "PRIVATE_LIMITED" | "OTHER" };

const HOLDER: Record<string, [string, GstinGuess["businessType"]]> = {
  P: ["Individual (proprietor)", "PROPRIETORSHIP"], F: ["Firm or LLP", "PARTNERSHIP"], C: ["Company", "PRIVATE_LIMITED"],
  H: ["Hindu undivided family", "OTHER"], A: ["Association of persons", "OTHER"], T: ["Trust", "OTHER"], B: ["Body of individuals", "OTHER"],
  L: ["Local authority", "OTHER"], J: ["Artificial juridical person", "OTHER"], G: ["Government", "OTHER"],
};

export function guessFromGstin(raw: string): GstinGuess | null {
  const g = raw.trim().toUpperCase().replace(/\s/g, "");
  if (g.length !== 15) return null;
  const pan = g.slice(2, 12), h = HOLDER[pan[3]] ?? ["Other", "OTHER" as const];
  return { gstin: g, valid: gstinChecksumOk(g), stateCode: g.slice(0, 2), stateName: GST_STATES[g.slice(0, 2)] ?? null, pan, holder: h[0], businessType: h[1] };
}
