import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { DEFAULT_LOCALE, isLocale, LOCALE_COOKIE, type Locale } from "./config";
import { translator, type Messages } from "./translate";
import en from "./messages/en.json";
import hi from "./messages/hi.json";
import gu from "./messages/gu.json";

export const MESSAGES: Record<Locale, Messages> = { en: en as Messages, hi: hi as Messages, gu: gu as Messages };
/** The person's language from the cookie the switcher sets; English when unset or unknown. Call inside Suspense. */
export const getLocale = cache(async (): Promise<Locale> => {
  const v = (await cookies()).get(LOCALE_COOKIE)?.value;
  return isLocale(v) ? v : DEFAULT_LOCALE;
});
export const getT = cache(async () => translator(MESSAGES[await getLocale()], MESSAGES.en));
