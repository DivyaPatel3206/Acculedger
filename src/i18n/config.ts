/** Languages (design spec, Phase 3): English stays the default; Hindi and Gujarati can be chosen. */
export const LOCALES = ["en", "hi", "gu"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";
export const LOCALE_COOKIE = "al-lang";
export const LOCALE_NAME: Record<Locale, string> = { en: "English", hi: "हिन्दी", gu: "ગુજરાતી" };
export const isLocale = (v: unknown): v is Locale => typeof v === "string" && (LOCALES as readonly string[]).includes(v);
