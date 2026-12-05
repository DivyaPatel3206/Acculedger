/**
 * Search everywhere: pure parts (no database). The query is untrusted text: it is only ever used as a bound
 * parameter (ILIKE with escaped wildcards) or matched in memory, never as SQL.
 */
export const MAX_QUERY = 80;

export type ParsedQuery = { text: string; like: string | null; amountPaise: bigint | null; gstinPrefix: string | null; hsnPrefix: string | null };

/** Escape LIKE wildcards so "50%" or "a_b" search literally. */
export function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** "1,18,000", "₹1180.50", "Rs 950", "1.18 lakh", "2 cr" → paise. Null when the text is not an amount. */
export function parseAmount(raw: string): bigint | null {
  const s = raw.toLowerCase().replace(/₹|rs\.?|inr/g, "").replace(/,/g, "").trim();
  const m = s.match(/^(\d+(?:\.\d{1,2})?)\s*(lakh|lakhs|lac|l|crore|crores|cr|k)?$/);
  if (!m) return null;
  const n = Number(m[1]);
  const mult = m[2] ? (m[2].startsWith("c") ? 1e7 : m[2] === "k" ? 1e3 : 1e5) : 1;
  const paise = Math.round(n * mult * 100);
  return Number.isSafeInteger(paise) && paise > 0 ? BigInt(paise) : null;
}

export function parseQuery(raw: string): ParsedQuery {
  const text = raw.normalize("NFKC").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_QUERY);
  const upper = text.toUpperCase().replace(/\s/g, "");
  return {
    text,
    like: text.length >= 2 ? `%${escapeLike(text)}%` : null,
    amountPaise: parseAmount(text),
    gstinPrefix: /^\d{2}[A-Z]{3,}[A-Z0-9]*$/.test(upper) && upper.length <= 15 ? upper : null,
    hsnPrefix: /^\d{2,8}$/.test(text) ? text : null,
  };
}

/** Places and settings people look for by name. `need` is the permission the page needs (checked by the caller). */
export type PlaceHit = { label: string; href: string; hint: string; need: string | null };
export const PLACES: readonly (PlaceHit & { words: string })[] = [
  { label: "Home", href: "/", hint: "Where you stand today", need: null, words: "home dashboard today" },
  { label: "Bills", href: "/ocr-upload", hint: "Upload and check bills", need: "documents:read", words: "bills upload scan photo ocr check review" },
  { label: "Sales", href: "/sales", hint: "Bills you sent", need: "sales:read", words: "sales invoices customers sent receivable collect" },
  { label: "Purchases", href: "/purchases", hint: "Bills you received", need: "purchases:read", words: "purchases suppliers received payable expenses" },
  { label: "Payments", href: "/payments", hint: "Money in and out", need: "payments:read", words: "payments money received paid upi cheque cash" },
  { label: "Passbook check", href: "/payments/bank-statement", hint: "Match bank entries with your books", need: "payments:read", words: "bank passbook statement reconcile match account aggregator connect" },
  { label: "Payment reminders", href: "/payments/reminders", hint: "Who gets reminded and when", need: "receivables:read", words: "reminders whatsapp email overdue" },
  { label: "GST", href: "/gst-reports", hint: "Tax you owe and registers", need: "gst:read", words: "gst tax registers cgst sgst igst itc set-off" },
  { label: "GST return drafts", href: "/gst-reports/returns", hint: "GSTR-1 and GSTR-3B drafts", need: "gst:read", words: "gstr-1 gstr1 gstr-3b gstr3b return draft file filing" },
  { label: "Parties", href: "/parties", hint: "Customers and suppliers", need: "parties:read", words: "parties customers suppliers buyers vendors gstin" },
  { label: "Products", href: "/products", hint: "Items and HSN codes", need: "products:read", words: "products items stock hsn sac codes" },
  { label: "Insights", href: "/insights", hint: "Trends and forecasts", need: "reports:read", words: "insights forecast trends charts late risk" },
  { label: "Assistant", href: "/assistant", hint: "Ask about your books", need: "reports:read", words: "assistant ask question chat ai" },
  { label: "Audit", href: "/audit-intelligence", hint: "Signals worth a look", need: "risk:read", words: "audit signals alerts checks duplicate trail log history" },
  { label: "Settings", href: "/admin", hint: "Team, business profile, automation", need: "members:read", words: "settings admin team members invite profile automation rules" },
  { label: "Notifications", href: "/notifications", hint: "Your alerts", need: null, words: "notifications alerts bell messages" },
];

/** In-memory match on places: every query word must start a word of the label or keywords. */
export function matchPlaces(q: string, allowed: (need: string) => boolean, limit = 4): PlaceHit[] {
  const ws = q.toLowerCase().split(/\s+/).filter(Boolean);
  if (!ws.length) return [];
  const scored = PLACES.flatMap((p) => {
    if (p.need && !allowed(p.need)) return [];
    const hay = `${p.label} ${p.words}`.toLowerCase().split(/[\s-]+/);
    if (!ws.every((w) => hay.some((h) => h.startsWith(w)))) return [];
    const score = p.label.toLowerCase().startsWith(ws[0]) ? 0 : 1;
    return [{ p, score }];
  });
  return scored.sort((a, b) => a.score - b.score).slice(0, limit).map(({ p }) => ({ label: p.label, href: p.href, hint: p.hint, need: p.need }));
}
