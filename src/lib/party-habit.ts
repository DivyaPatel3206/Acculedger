/** How a party pays (design spec: "payment habit"). Pure, from bills that are fully paid and had a due date. */
export type PaidBill = { dueDate: string; paidOn: string };
export type Habit = { bills: number; onTime: number; avgDaysLate: number; sentence: string } | null;

const days = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

export function paymentHabit(paid: PaidBill[], who: "they" | "you" = "they"): Habit {
  if (!paid.length) return null;
  const late = paid.map((p) => Math.max(0, days(p.dueDate, p.paidOn)));
  const onTime = late.filter((d) => d === 0).length;
  const lateOnes = late.filter((d) => d > 0);
  const avg = lateOnes.length ? Math.round(lateOnes.reduce((a, b) => a + b, 0) / lateOnes.length) : 0;
  const subject = who === "they" ? "They" : "You";
  const sentence = paid.length < 3
    ? `Too few paid bills to see a habit yet (${paid.length}).`
    : onTime === paid.length ? `${subject} paid all ${paid.length} bills on time.`
      : `${subject} paid ${onTime} of ${paid.length} bills on time; late ones came ${avg} day${avg === 1 ? "" : "s"} late on average.`;
  return { bills: paid.length, onTime, avgDaysLate: avg, sentence };
}
