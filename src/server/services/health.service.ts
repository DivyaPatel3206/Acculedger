export type HealthReport = { status: "ok"; service: "acculedger"; time: string };
export function getHealth(now: Date = new Date()): HealthReport {
  return { status: "ok", service: "acculedger", time: now.toISOString() };
}
