"use server";
import { revalidatePath } from "next/cache";
import { z, ZodError } from "zod";
import { getCurrentActor } from "@/server/auth/session";
import { ForbiddenError } from "@/server/security/permissions";
import { ForbiddenDbError, NotFoundDbError, RuleError } from "@/server/db/pg-errors";
import { isIsoDate, RECURRENCES } from "@/lib/calendar";
import { cancelTask, completeTask, createTask, reopenTask, rescheduleTask, saveDeadline, setDeadlineActive } from "./calendar.service";

type Result = { ok: true; message: string } | { ok: false; message: string };
async function org() {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId) throw new ForbiddenError("org");
  return { actor: s.actor, orgId };
}
function fail(e: unknown): Result {
  if (e instanceof ForbiddenError || e instanceof ForbiddenDbError) return { ok: false, message: "Your role cannot change this." };
  if (e instanceof NotFoundDbError) return { ok: false, message: "Not found." };
  if (e instanceof RuleError) return { ok: false, message: e.message };
  if (e instanceof ZodError) return { ok: false, message: e.issues[0]?.message && !/^Invalid|Expected/.test(e.issues[0].message) ? e.issues[0].message : "Some fields are missing or invalid." };
  if ((e as { code?: string })?.code === "P2002") return { ok: false, message: "That already exists (or the next repeat is already open)." };
  console.error("calendar action failed", (e as Error).name);
  return { ok: false, message: "Something went wrong. Please try again." };
}
const refresh = () => revalidatePath("/calendar");
const uuid = z.string().regex(/^[0-9a-f-]{36}$/, "Not found.");
const date = z.string().refine(isIsoDate, "Choose a valid date.");
const rupees = z.string().trim().optional().transform((v, ctx) => {
  if (!v) return null;
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(v.replaceAll(",", ""))) { ctx.addIssue({ code: "custom", message: "Enter the amount in rupees, for example 18500." }); return z.NEVER; }
  const [r, p = ""] = v.replaceAll(",", "").split(".");
  const paise = BigInt(r) * 100n + BigInt((p + "00").slice(0, 2));
  return paise > 0n ? paise : null;
});

const TaskSchema = z.object({
  title: z.string().trim().min(1, "Give the task a title.").max(140, "Keep the title under 140 characters."),
  notes: z.string().trim().max(1000).optional(),
  dueDate: date,
  kind: z.enum(["TASK", "FOLLOW_UP", "RECURRING_EXPENSE", "RECONCILIATION"]),
  recurrence: z.enum(RECURRENCES),
  amount: rupees,
});

export async function createTaskAction(_: unknown, form: FormData): Promise<Result> {
  try {
    const { actor, orgId } = await org();
    const v = TaskSchema.parse({ title: form.get("title"), notes: form.get("notes") || undefined, dueDate: form.get("dueDate"), kind: form.get("kind") || "TASK", recurrence: form.get("recurrence") || "NONE", amount: form.get("amount") || undefined });
    if (v.kind === "RECURRING_EXPENSE" && v.recurrence === "NONE") return { ok: false, message: "A recurring expense needs a repeat (monthly, for example)." };
    await createTask(actor, orgId, { title: v.title, notes: v.notes ?? null, dueDate: v.dueDate, kind: v.kind, recurrence: v.recurrence, amountPaise: v.kind === "RECURRING_EXPENSE" ? v.amount : null });
    refresh();
    return { ok: true, message: "Added to the calendar." };
  } catch (e) { return fail(e); }
}

/** Move a task (drag and drop or the date field). Always confirmed by the person first, in the interface. */
export async function rescheduleTaskAction(taskId: string, toDate: string, note?: string): Promise<Result> {
  try {
    const { actor, orgId } = await org();
    const r = await rescheduleTask(actor, orgId, uuid.parse(taskId), date.parse(toDate), note ? z.string().max(500).parse(note) : null);
    refresh();
    return { ok: true, message: r.moved ? "Moved. The change is kept in the task's history." : "It was already on that date." };
  } catch (e) { return fail(e); }
}
export async function completeTaskAction(taskId: string): Promise<Result> {
  try {
    const { actor, orgId } = await org();
    const r = await completeTask(actor, orgId, uuid.parse(taskId));
    refresh();
    return { ok: true, message: r.next ? `Done. The next repeat is on ${r.next}.` : "Done." };
  } catch (e) { return fail(e); }
}
export async function reopenTaskAction(taskId: string): Promise<Result> {
  try { const { actor, orgId } = await org(); await reopenTask(actor, orgId, uuid.parse(taskId)); refresh(); return { ok: true, message: "Reopened." }; } catch (e) { return fail(e); }
}
export async function cancelTaskAction(taskId: string): Promise<Result> {
  try { const { actor, orgId } = await org(); await cancelTask(actor, orgId, uuid.parse(taskId)); refresh(); return { ok: true, message: "Cancelled. It stays in the history." }; } catch (e) { return fail(e); }
}

const DeadlineSchema = z.object({
  id: uuid.optional(),
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,20}$/, "Use a short code such as GSTR3B or TDS."),
  label: z.string().trim().min(1, "Give the deadline a name.").max(80),
  frequency: z.enum(["MONTHLY", "QUARTERLY", "YEARLY"]),
  dayOfMonth: z.coerce.number().int().min(1, "Day 1 to 31.").max(31, "Day 1 to 31."),
  monthsAfterPeriod: z.coerce.number().int().min(0).max(12),
  yearMonth: z.coerce.number().int().min(1).max(12).optional(),
  leadDays: z.coerce.number().int().min(0).max(30),
  source: z.string().trim().min(3, "Say where you checked this date (for example, the GST portal or your CA).").max(200),
  active: z.enum(["on", "off"]).optional(),
});
/** Add or change a deadline. The person states where the date comes from; saving records them as having confirmed it. */
export async function saveDeadlineAction(_: unknown, form: FormData): Promise<Result> {
  try {
    const { actor, orgId } = await org();
    const v = DeadlineSchema.parse({
      id: form.get("id") || undefined, code: form.get("code"), label: form.get("label"), frequency: form.get("frequency"), dayOfMonth: form.get("dayOfMonth"),
      monthsAfterPeriod: form.get("monthsAfterPeriod") ?? 1, yearMonth: form.get("yearMonth") || undefined, leadDays: form.get("leadDays") ?? 3, source: form.get("source"), active: form.get("active") || undefined,
    });
    if (v.frequency === "YEARLY" && !v.yearMonth) return { ok: false, message: "Choose the month a yearly deadline falls in." };
    await saveDeadline(actor, orgId, { ...v, id: v.id ?? null, yearMonth: v.yearMonth ?? null, active: v.active !== "off" });
    refresh();
    return { ok: true, message: "Saved. It shows in the calendar as a reminder; AccuLedger does not file returns." };
  } catch (e) { return fail(e); }
}
export async function setDeadlineActiveAction(id: string, active: boolean): Promise<Result> {
  try { const { actor, orgId } = await org(); await setDeadlineActive(actor, orgId, uuid.parse(id), active === true); refresh(); return { ok: true, message: active ? "Turned on." : "Turned off. It no longer shows in the calendar." }; } catch (e) { return fail(e); }
}
