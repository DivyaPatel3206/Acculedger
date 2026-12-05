/**
 * Active hours for frequent jobs (free hosting). Neon's free plan counts compute hours, and the database only sleeps
 * after a few idle minutes, so a job every few minutes around the clock can keep it awake all month. JOBS_ACTIVE_HOURS
 * (e.g. "9-21") limits the frequent "payments" safety-net job to those hours in APP_TIMEZONE. Pure, for tests.
 */
export type HourWindow = { from: number; to: number };

/** "9-21" → {from: 9, to: 21}: from 09:00 up to (not including) 21:00. "22-6" wraps past midnight. */
export function parseHours(spec: string | undefined | null): HourWindow | null {
  const m = /^\s*(\d{1,2})\s*-\s*(\d{1,2})\s*$/.exec(spec ?? "");
  if (!m) return null;
  const from = Number(m[1]), to = Number(m[2]);
  if (from > 23 || to > 24 || from === to) return null;
  return { from, to };
}
export function hourIn(now: Date, timeZone: string): number {
  const h = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hourCycle: "h23", timeZone }).format(now);
  return Number(h) % 24;
}
export function withinHours(now: Date, timeZone: string, w: HourWindow | null): boolean {
  if (!w) return true;
  const h = hourIn(now, timeZone);
  return w.from < w.to ? h >= w.from && h < w.to : h >= w.from || h < w.to;
}
