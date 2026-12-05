/** Assistant (design spec): suggested questions drawn from the person's own data. Pure; read-only questions only. */
export type IdeaFacts = { overdueCount: number | null; toCheck: number | null; bankToMatch: number | null; topDebtor: string | null; gstMonth: string | null; disputes: number | null };

export function assistantIdeas(f: IdeaFacts, max = 6): string[] {
  const out: string[] = [];
  if (f.overdueCount) out.push(`Which ${f.overdueCount === 1 ? "bill is" : `${f.overdueCount} bills are`} overdue, and who owes the most?`);
  if (f.topDebtor) out.push(`How much does ${f.topDebtor} owe me, and how have they paid before?`);
  if (f.gstMonth) out.push(`What GST do I owe for ${f.gstMonth}?`);
  if (f.toCheck) out.push(`Which uploaded bills still need checking?`);
  if (f.bankToMatch) out.push(`Which bank entries are not matched with my books yet?`);
  if (f.disputes) out.push(`What problems have buyers or suppliers raised?`);
  for (const g of ["How much did I sell this month?", "Which products sold the most?", "Summarize my purchases this month."]) if (out.length < max) out.push(g);
  return out.slice(0, max);
}
