// Substring match for credential-like keys; exact match for PAN/bank/OTP keys (avoids redacting e.g. "company").
const SENSITIVE =
  /password|secret|token|api[_-]?key|authorization|cookie|^(pan|panNumber|panEncrypted|panLast4|accountNumber|accountEncrypted|accountLast4|ifsc|cvv|otp)$/i;
/** Deep-redacts sensitive keys before anything is written to audit logs or app logs. */
export function redact<T>(value: T): T {
  if (Array.isArray(value)) return value.map(redact) as T;
  if (value && typeof value === "object" && !(value instanceof Date)) {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [
        k,
        SENSITIVE.test(k) ? "[redacted]" : redact(v),
      ]),
    ) as T;
  }
  return value;
}
