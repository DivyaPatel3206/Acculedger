/**
 * Query processing and intent detection. Pure and deterministic: the question decides which read-only tools run —
 * never retrieved documents and never the model — so prompt injection cannot trigger tools or widen access.
 */
export type Period = { from: string; to: string; label: string }; // inclusive YYYY-MM-DD
export type ToolName =
  | "invoice_lookup" | "payment_status" | "sales_summary" | "purchase_summary" | "overdue_invoices" | "outstanding_customers"
  | "supplier_payables" | "top_products" | "customer_trends" | "supplier_transactions" | "audit_alerts" | "gst_summary"
  | "sales_trend" | "forecast" | "recommendations";
export type ToolCall = { tool: ToolName; params: Record<string, string | number | null> };
export type Intent =
  | { kind: "REFUSE_ACTION"; reason: string }
  | { kind: "STRUCTURED"; label: string; tools: ToolCall[]; period: Period; useDocuments: boolean }
  | { kind: "DOCUMENTS"; label: string; tools: []; period: Period; useDocuments: true };

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const addDays = (s: string, n: number) => new Date(Date.parse(`${s}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Resolves the period named in a question relative to `today` (YYYY-MM-DD, business time zone). Default: this month. */
export function parsePeriod(q: string, today: string): Period {
  const s = q.toLowerCase(), [ty, tm] = today.split("-").map(Number);
  const fy = /\b(?:fy|financial year)\s*(\d{4})\s*[-/]\s*(\d{2,4})\b/.exec(s);
  if (fy) { const y = Number(fy[1]); return { from: ymd(y, 4, 1), to: ymd(y + 1, 3, 31), label: `FY ${y}-${String(y + 1).slice(2)}` }; }
  if (/\b(this|current) (financial year|fy)\b|\bfinancial year\b|\bthis fy\b/.test(s)) { const y = tm >= 4 ? ty : ty - 1; return { from: ymd(y, 4, 1), to: today, label: `FY ${y}-${String(y + 1).slice(2)} to date` }; }
  const lastN = /\b(?:last|past) (\d{1,3}) days\b/.exec(s);
  if (lastN) { const n = Math.min(366, Math.max(1, Number(lastN[1]))); return { from: addDays(today, -(n - 1)), to: today, label: `last ${n} days` }; }
  const lastNM = /\b(?:last|past) (\d{1,2}) months\b/.exec(s);
  if (lastNM) { const n = Math.min(24, Math.max(1, Number(lastNM[1]))); const d = new Date(Date.UTC(ty, tm - 1 - (n - 1), 1)); return { from: d.toISOString().slice(0, 10), to: today, label: `last ${n} months` }; }
  if (/\blast month\b|\bprevious month\b/.test(s)) { const y = tm === 1 ? ty - 1 : ty, m = tm === 1 ? 12 : tm - 1; return { from: ymd(y, m, 1), to: ymd(y, m, lastDay(y, m)), label: `${cap(MONTHS[m - 1])} ${y}` }; }
  if (/\bthis year\b|\bytd\b|\byear to date\b/.test(s)) return { from: ymd(ty, 1, 1), to: today, label: `${ty} to date` };
  if (/\btoday\b/.test(s)) return { from: today, to: today, label: "today" };
  for (let i = 0; i < 12; i++) {
    const m = new RegExp(`\\b(?:${MONTHS[i]}|${MONTHS[i].slice(0, 3)})\\b\\.?\\s*(\\d{4})?`).exec(s);
    if (m && !(MONTHS[i] === "may" && !m[1] && /\bmay (i|we|you)\b/.test(s))) {
      const month = i + 1;
      const y = m[1] ? Number(m[1]) : month > tm ? ty - 1 : ty; // a month later than now means last year's
      const to = y === ty && month === tm ? today : ymd(y, month, lastDay(y, month));
      return { from: ymd(y, month, 1), to, label: `${cap(MONTHS[i])} ${y}` };
    }
  }
  return { from: ymd(ty, tm, 1), to: today, label: "this month" };
}
const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

/** Requests to change something. The assistant is read-only and refuses these before any retrieval. */
const ACTION = /\b(pay|make (?:a )?payment|transfer (?:money|funds)|send (?:money|payment|reminder)|initiate|approve|reject|resolve (?:the )?dispute|accept (?:the )?(?:invoice|dispute)|file (?:my |the )?(?:gst|tax|return)|submit (?:the )?(?:gst|return)|invest|commit|change\b.{0,40}\b(?:permissions?|roles?|ratings?|access)|grant|revoke|delete|remove|update|edit|modify|cancel|mark\b.{0,40}\b(?:as )?(?:paid|received|cleared)|record (?:a )?payment|issue (?:a )?credit note|rate (?:the )?supplier|create (?:an? )?(?:invoice|payment|user))\b/;
const QUESTION_ONLY = /^\s*(how (?:do|can|should) i|can you explain|explain|what (?:does|is) (?:it|the process))/;

export function detectIntent(question: string, today: string): Intent {
  const q = question.toLowerCase().replace(/\s+/g, " ").trim();
  if (ACTION.test(q) && !QUESTION_ONLY.test(q) && !/\bshould i\b|\bwhich\b|\bwhat\b.*\b(?:to|should)\b/.test(q))
    return { kind: "REFUSE_ACTION", reason: "I am a read-only assistant. I cannot make payments, change records, approve disputes, file returns, invest or change permissions. You can do this yourself on the relevant page." };
  const period = parsePeriod(q, today);
  const tools: ToolCall[] = [];
  const add = (tool: ToolName, params: ToolCall["params"] = {}) => { if (!tools.some((t) => t.tool === tool)) tools.push({ tool, params }); };
  const inv = /\b(?:invoice|inv|bill)\s*(?:no\.?|number|#)?\s*[:#]?\s*([a-z0-9][a-z0-9\-/]{1,30})\b/.exec(q);
  const invNo = inv && /\d/.test(inv[1]) ? question.slice(inv.index).match(/[A-Za-z0-9][A-Za-z0-9\-/]{1,30}/g)?.find((t) => /\d/.test(t)) ?? null : null;
  const partyRe = (lead: string) => new RegExp(`\\b(?:${lead})\\s+([a-z][a-z0-9&.\\- ]{1,40}?)(?:\\s+(?:in|for|during|this|last|since|over|from)\\b|[?.,]|$)`).exec(q)?.[1]?.trim() ?? null;
  const party = partyRe("supplier|vendor|customer") ?? partyRe("from|with");
  const from = period.from, to = period.to;
  if (invNo && /\b(status|paid|due|where|state|detail|show|what)\b/.test(q)) add("invoice_lookup", { number: invNo });
  if (/\bpayment status\b|\bhas .* paid\b|\bpayment for\b/.test(q)) add("payment_status", { number: invNo });
  if (/\boverdue\b|\bpast due\b|\blate payment/.test(q)) add(/\bsupplier|vendor|payable|we owe|i owe\b/.test(q) ? "supplier_payables" : "overdue_invoices", { side: "receivable" });
  if (/\bcustomers?\b.*\b(outstanding|owe|pending|unpaid|due)\b|\b(outstanding|unpaid) (payments|invoices|receivables)\b|\bwho owes\b/.test(q)) add("outstanding_customers");
  if (/\b(?:suppliers?|vendors?)\b.*\b(delay\w*|late|overdue|pending|unpaid|outstanding)\b|\bpayables?\b/.test(q)) add("supplier_payables");
  if (/\bsupplier|vendor\b/.test(q) && /\b(transactions?|purchases?|invoices?|bills?)\b/.test(q) && party && !/\bdelay\w*|\blate\b|\boverdue\b/.test(q)) add("supplier_transactions", { name: party, from, to });
  if (/\b(products?|items?)\b.*\b(highest|top|best|most|sold|selling|performance|declin)\b|\b(top|best)[- ]selling\b/.test(q)) add("top_products", { from, to });
  if (/\bcustomers?\b.*\b(top|best|largest|biggest|trend|performance)\b/.test(q)) add("customer_trends", { from, to });
  if (/\btrend|growth|compare|comparison|month[- ]over[- ]month|monthly\b/.test(q) && /\bsales|revenue\b/.test(q)) add("sales_trend", { months: 12 });
  if (/\bforecast|predict|projection|next (month|quarter)|expected sales\b/.test(q)) add("forecast", { metric: /\bpurchase/.test(q) ? "purchases" : /\bcash\b/.test(q) ? "cash_collected" : "sales", horizon: 3 });
  if (/\b(sales|revenue|turnover|sold)\b/.test(q) && !tools.some((t) => ["top_products", "customer_trends", "sales_trend", "forecast"].includes(t.tool))) add("sales_summary", { from, to });
  if (/\b(purchases?|expenses?|spend|spent|bought)\b/.test(q)) add("purchase_summary", { from, to });
  if (/\bgst\b|\btax\b|\bitc\b|\binput credit\b/.test(q)) add("gst_summary", { from, to });
  if (/\bflag|flagged|audit|alert|anomal|discrepanc|dispute|mismatch|bounced?\b/.test(q)) add("audit_alerts", { number: invNo });
  if (/\b(improve|improvement|strateg|recommend|suggest|advice|should (?:i|we)|grow|increase)\b/.test(q)) { add("recommendations", { from, to }); add("sales_trend", { months: 12 }); }
  if (tools.length === 0) return { kind: "DOCUMENTS", label: "document question", tools: [], period, useDocuments: true };
  const useDocuments = /\bwhy|explain|reason|gst|discrepanc|dispute|flag|policy|terms|document|contract|note|delivery|strateg|recommend|improve\b/.test(q);
  return { kind: "STRUCTURED", label: tools.map((t) => t.tool).join("+"), tools, period, useDocuments };
}

export function followUps(intent: Intent): string[] {
  if (intent.kind === "REFUSE_ACTION") return ["Which invoices are overdue?", "How much sales were recorded this month?"];
  const t = intent.kind === "STRUCTURED" ? intent.tools.map((x) => x.tool) : [];
  const s: string[] = [];
  if (t.includes("sales_summary")) s.push("How much cash was collected in the same period?", "What products generated the highest sales?");
  if (t.includes("overdue_invoices") || t.includes("outstanding_customers")) s.push("Which customers have outstanding payments?", "Suggest how to improve collections.");
  if (t.includes("purchase_summary")) s.push("Which suppliers have delayed payments?", "Summarize GST this month.");
  if (t.includes("sales_trend") || t.includes("forecast")) s.push("Forecast sales for the next 3 months.", "Compare this month with last month.");
  if (t.includes("audit_alerts")) s.push("Which invoices are overdue?", "Show open disputes.");
  if (s.length === 0) s.push("How much sales were recorded this month?", "Which invoices are overdue?", "Summarize recorded purchases this month.");
  return [...new Set(s)].slice(0, 3);
}

const PERIOD_WORDS = /\b(today|this|last|past|previous|month|year|fy|financial|ytd|days|quarter|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec|\d{4})\b/;
/**
 * Short follow-ups ("and last month?", "what about October") reuse the tools of the previous question in the
 * thread with the new period. Still derived only from the user's own messages.
 */
export function resolveFollowUp(question: string, previousQuestion: string | null, today: string): Intent {
  const direct = detectIntent(question, today);
  if (direct.kind !== "DOCUMENTS" || !previousQuestion || question.trim().split(/\s+/).length > 8) return direct;
  const prev = detectIntent(previousQuestion, today);
  if (prev.kind !== "STRUCTURED" || !PERIOD_WORDS.test(question.toLowerCase())) return direct;
  const period = parsePeriod(question, today);
  const tools = prev.tools.map((t) => ("from" in t.params ? { ...t, params: { ...t.params, from: period.from, to: period.to } } : t));
  return { ...prev, tools, period, label: `${prev.label} (follow-up)` };
}
