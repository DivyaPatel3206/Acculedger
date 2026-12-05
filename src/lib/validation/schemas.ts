import { z } from "zod";
import { GSTIN_RE, PAN_RE, gstinChecksumOk, isStateCode } from "./india";

export const SELF_REGISTER_PERSONAS = [
  "INDUSTRY",
  "SUPPLIER",
  "RETAILER",
  "CUSTOMER",
  "AUDITOR",
] as const; // never ADMIN
export const BUSINESS_PERSONAS = ["INDUSTRY", "SUPPLIER", "RETAILER"] as const;
export const BUSINESS_TYPES = [
  "PROPRIETORSHIP",
  "PARTNERSHIP",
  "LLP",
  "PRIVATE_LIMITED",
  "PUBLIC_LIMITED",
  "OTHER",
] as const;

const email = z.string().trim().toLowerCase().email().max(254);
export const passwordSchema = z
  .string()
  .min(10, "Use at least 10 characters")
  .max(128)
  .regex(/[a-z]/, "Include a lowercase letter")
  .regex(/[A-Z]/, "Include an uppercase letter")
  .regex(/[0-9]/, "Include a number");

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(100),
  email,
  password: passwordSchema,
  persona: z.enum(SELF_REGISTER_PERSONAS),
});
export const loginSchema = z.object({ email, password: z.string().min(1).max(128) });
export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
});

const gstin = z
  .string()
  .trim()
  .toUpperCase()
  .refine((v) => GSTIN_RE.test(v) && gstinChecksumOk(v), "Invalid GSTIN");
const pan = z.string().trim().toUpperCase().regex(PAN_RE, "Invalid PAN");

export const businessProfileSchema = z
  .object({
    legalName: z.string().trim().min(2).max(200),
    tradeName: z.string().trim().max(200).optional(),
    businessType: z.enum(BUSINESS_TYPES),
    gstin: gstin.optional(),
    pan: pan.optional(),
    addressLine1: z.string().trim().min(3).max(200),
    addressLine2: z.string().trim().max(200).optional(),
    city: z.string().trim().min(2).max(100),
    stateCode: z.string().refine(isStateCode, "Invalid GST state code"),
    pincode: z.string().regex(/^[1-9][0-9]{5}$/, "Invalid PIN code"),
    contactEmail: email,
    contactPhone: z.string().regex(/^[6-9][0-9]{9}$/, "Enter a 10-digit Indian mobile number"),
  })
  .superRefine((v, ctx) => {
    if (v.gstin && v.gstin.slice(0, 2) !== v.stateCode)
      ctx.addIssue({
        code: "custom",
        path: ["gstin"],
        message: "GSTIN state does not match state code",
      });
    if (v.gstin && v.pan && v.gstin.slice(2, 12) !== v.pan)
      ctx.addIssue({ code: "custom", path: ["pan"], message: "PAN does not match the GSTIN" });
  });
export const createOrganizationSchema = businessProfileSchema.and(
  z.object({ orgName: z.string().trim().min(2).max(120).optional() }),
);
export type BusinessProfileInput = z.infer<typeof businessProfileSchema>;

export const addMemberSchema = z.object({ email, role: z.enum(["ACCOUNTANT", "STAFF"]) });
export const changeRoleSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(["OWNER", "ACCOUNTANT", "STAFF"]),
});
