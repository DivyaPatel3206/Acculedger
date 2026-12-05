"use client";
import { createContext, useContext, useMemo } from "react";
import { DEFAULT_LOCALE, type Locale } from "./config";
import { translator, type Messages } from "./translate";

const Ctx = createContext<{ locale: Locale; messages: Messages; fallback: Messages }>({ locale: DEFAULT_LOCALE, messages: {}, fallback: {} });
/** Server components pass the messages a client subtree needs (one namespace or a few), not every file. */
export function I18nProvider({ locale, messages, fallback, children }: { locale: Locale; messages: Messages; fallback: Messages; children: React.ReactNode }) {
  return <Ctx.Provider value={{ locale, messages, fallback }}>{children}</Ctx.Provider>;
}
export function useT() {
  const c = useContext(Ctx);
  return useMemo(() => translator(c.messages, c.fallback), [c.messages, c.fallback]);
}
export const useLocale = () => useContext(Ctx).locale;
