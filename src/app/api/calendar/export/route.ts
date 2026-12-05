import { getCurrentActor } from "@/server/auth/session";
import { calendarEvents } from "@/server/calendar/calendar.service";
import { ForbiddenError } from "@/server/security/permissions";
import { RuleError } from "@/server/db/pg-errors";
import { localDate } from "@/server/reminders/plan";
import { getEnv } from "@/lib/env";
import { addDays, CATEGORY_LABEL, isIsoDate, STATE_LABEL, toIcs } from "@/lib/calendar";
import { csvCell } from "@/lib/csv";
import { inr } from "@/lib/format";

/**
 * Calendar export for the signed-in member: an .ics file (all-day events, for Google Calendar, Outlook or a phone) or
 * a CSV agenda. The same events and permissions as the calendar page; at most two months per file. Predicted events
 * are labelled as estimates in the file too. Nothing is sent anywhere: the file is downloaded by the person.
 */
export async function GET(req: Request) {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) return new Response("Unauthorized", { status: 401 });
  const q = new URL(req.url).searchParams;
  const today = localDate(new Date(), getEnv().APP_TIMEZONE);
  const from = isIsoDate(q.get("from")) ? q.get("from")! : today;
  const to = isIsoDate(q.get("to")) ? q.get("to")! : addDays(from, 61);
  const format = q.get("format") === "csv" ? "csv" : "ics";
  try {
    const d = await calendarEvents(s.actor, orgId, from, to, today);
    const name = `acculedger-calendar-${from}-to-${to}`;
    const headers = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
    if (format === "csv") {
      const rows = [["Date", "Category", "What", "Detail", "Amount (₹)", "In/Out", "Status", "Open in AccuLedger"],
        ...d.events.map((e) => [e.date, CATEGORY_LABEL[e.category], e.title, e.detail ?? "", e.amountPaise ? (Number(BigInt(e.amountPaise)) / 100).toFixed(2) : "", e.direction ?? "", STATE_LABEL[e.state], e.href])];
      return new Response("﻿" + rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n", { headers: { ...headers, "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"` } });
    }
    const origin = new URL(getEnv().BETTER_AUTH_URL).origin;
    const ics = toIcs(d.events, { calendarName: "AccuLedger financial calendar", origin, now: new Date(), amount: (p) => inr(BigInt(p)) });
    return new Response(ics, { headers: { ...headers, "content-type": "text/calendar; charset=utf-8", "content-disposition": `attachment; filename="${name}.ics"` } });
  } catch (e) {
    if (e instanceof ForbiddenError) return new Response("Forbidden", { status: 403 });
    if (e instanceof RuleError) return new Response(e.message, { status: 400 });
    return new Response("Export failed", { status: 500 });
  }
}
