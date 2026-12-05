import { getCurrentActor } from "@/server/auth/session";
import { can } from "@/server/security/permissions";
import { canUseAssistant, listThreads } from "@/server/rag/assistant.service";
import { indexStatus } from "@/server/rag/ingest.service";
import { getLlm } from "@/server/llm";
import { AssistantChat } from "@/components/assistant/assistant-chat";
import { attentionSummary, homeSummary } from "@/server/dashboards/dashboard.service";
import { partyBalances } from "@/server/services/parties.service";
import { localDate } from "@/server/reminders/plan";
import { getEnv } from "@/lib/env";
import { assistantIdeas } from "@/lib/assistant-ideas";
import { PageHeader } from "@/components/page-layout";

export default async function AssistantPage({ searchParams }: { searchParams: Promise<{ thread?: string }> }) {
  const s = await getCurrentActor();
  const orgId = s?.actor.membership?.orgId;
  if (!s || !orgId || !canUseAssistant(s.actor, orgId)) return <PageHeader title="Assistant" sub="The assistant is for members of a business." />;
  const { thread } = await searchParams;
  const llm = getLlm();
  const [threads, index] = await Promise.all([listThreads(s.actor, orgId), can(s.actor, "documents:read", { orgId }) ? indexStatus(s.actor, orgId) : Promise.resolve(null)]);
  // Suggested questions from this business's own situation (counts only; nothing is sent anywhere until the person asks).
  const today = localDate(new Date(), getEnv().APP_TIMEZONE);
  const reports = can(s.actor, "reports:read", { orgId });
  const [att, home, bal] = reports ? await Promise.all([attentionSummary(s.actor, orgId, today), homeSummary(s.actor, orgId, today), can(s.actor, "parties:read", { orgId }) ? partyBalances(s.actor, orgId, 1) : Promise.resolve(null)]).catch(() => [null, null, null] as const) : [null, null, null] as const;
  const [y, mo] = today.split("-").map(Number);
  const gstMonth = can(s.actor, "gst:read", { orgId }) ? new Date(Date.UTC(y, mo - 2, 1)).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }) : null;
  const ideas = assistantIdeas({ overdueCount: att?.overdue?.count ?? null, toCheck: home?.toCheck ?? null, bankToMatch: home?.bankToMatch ?? null, topDebtor: bal?.owedToYou?.[0]?.name ?? null, gstMonth, disputes: att?.disputes ?? null });
  const modelLabel = llm.generator ? `${llm.generator.model} (${llm.generator.provider === "ollama" ? "Ollama" : "OpenAI-compatible server"}), checked against your records` : "direct summaries of your records (no language model configured)";
  return (
    <div className="space-y-gr-5">
      <PageHeader kicker="Analysis / Assistant" title="Assistant" sub="Ask about your books. Answers come from your records and link to the entries they came from. It only reads: it cannot pay, edit, approve, file or change who can see what." />
      <AssistantChat
        threads={threads.map((t) => ({ id: t.id, title: t.title, updatedAt: t.updatedAt.toISOString() }))}
        initialThreadId={thread && /^[0-9a-f-]{36}$/.test(thread) && threads.some((t) => t.id === thread) ? thread : null}
        canReindex={can(s.actor, "documents:write", { orgId }) && can(s.actor, "reports:read", { orgId })}
        index={index && { chunks: index.chunks, embedded: index.embedded }}
        modelLabel={modelLabel}
        suggested={ideas}
      />
    </div>
  );
}
