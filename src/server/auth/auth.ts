import "server-only";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { nextCookies } from "better-auth/next-js";
import { phoneNumber } from "better-auth/plugins";
import { getSms } from "@/server/notifications/sms";
import { indianMobile, phoneEmail } from "@/lib/phone";
import { getEnv } from "@/lib/env";
import { db } from "@/server/db/client";
import { authRateStorage } from "@/server/security/rate-limit";

const env = getEnv();
const sms = getSms();
export const auth = betterAuth({
  database: prismaAdapter(db, { provider: "postgresql" }),
  secret: env.BETTER_AUTH_SECRET,
  baseURL: env.BETTER_AUTH_URL,
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 10,
    maxPasswordLength: 128,
    autoSignIn: true,
    // Email delivery is not wired yet. Never log the reset URL/token: it is a credential.
    sendResetPassword: async ({ user }) => {
      console.warn(
        `[auth] password reset requested for user ${user.id}; email provider not configured`,
      );
    },
  },
  user: {
    // persona defaults to least-privilege CUSTOMER; it is NOT client-settable through the auth endpoints.
    additionalFields: {
      persona: { type: "string", required: false, defaultValue: "CUSTOMER", input: false },
    },
  },
  // cookieCache: the session is verified from a signed, short-lived cookie for up to 5 minutes instead of a database
  // query on every request. Trade-off: a session revoked on another device stays usable for at most 5 minutes.
  // Authorization (membership, role, engagement) is still resolved from the database on every request.
  session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24, cookieCache: { enabled: true, maxAge: 5 * 60 } },
  advanced: { database: { generateId: false }, useSecureCookies: env.NODE_ENV === "production" },
  // Explicit limits, counted in Postgres (migration 0018) so they hold across every serverless copy of the app.
  // Keys are hashed before they are stored (no raw IP addresses in the table).
  rateLimit: {
    enabled: env.NODE_ENV !== "test",
    customStorage: authRateStorage,
    window: 60,
    max: 100,
    customRules: {
      "/sign-in/email": { window: 60, max: 5 },
      "/sign-up/email": { window: 3600, max: 10 },
      "/forget-password": { window: 3600, max: 5 },
      "/request-password-reset": { window: 3600, max: 5 },
      "/phone-number/send-otp": { window: 3600, max: 5 },
      "/phone-number/verify": { window: 600, max: 10 },
    },
  },
  plugins: [
    nextCookies(),
    // Phase 3: sign in with a mobile number and a 6-digit code. Only when an SMS adapter is configured. A first
    // verified number creates a least-privilege account (persona CUSTOMER) with a reserved ".invalid" email.
    ...(sms
      ? [phoneNumber({
          otpLength: 6, expiresIn: 300, allowedAttempts: 3,
          phoneNumberValidator: (p: string) => indianMobile(p) === p,
          // Not awaited: waiting would slow the request and leak timing. The code itself is never logged here.
          sendOTP: ({ phoneNumber: to, code }: { phoneNumber: string; code: string }) => {
            void sms.sendOtp(to, code).then((r) => { if (!r.ok) console.warn(`[sms] sign-in code to …${to.slice(-4)} not sent: ${r.error}`); });
          },
          signUpOnVerification: { getTempEmail: (p: string) => phoneEmail(p), getTempName: () => "New user" },
        })]
      : []),
  ],
});
