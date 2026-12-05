"use client";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { clearHistoryAction, deleteThreadAction, loadThreadAction, reindexAction, sourcePreviewAction } from "@/server/rag/actions";

type Citation =
  | { id: string; kind: "document"; title: string; documentId: string; sourceType: string; page: number | null; section: string | null; version: number; excerpt: string; score: number }
  | { id: string; kind: "record"; title: string; tool: string; records: { type: string; id: string; label: string; href?: string }[] };
type Msg = { id: string; role: "user" | "assistant"; content: string; status: string; citations: Citation[]; followUps: string[]; notice?: string; mode?: string; pending?: boolean; error?: boolean };
type Thread = { id: string; title: string; updatedAt: string };
type Preview = { title: string; sourceType: string; version: number; href: string | null; chunks: { chunkIndex: number; page: number | null; section: string | null; content: string }[] };

const SUGGESTED = [
  "How much sales were recorded this month?",
  "Which invoices are overdue?",
  "Which customers have outstanding payments?",
  "What products generated the highest sales?",
  "Summarize recorded purchases this month.",
  "Suggest strategies to improve business performance.",
];

/** Splits "[F1]" / "[D2]" markers into clickable citation chips. */
function Cited({ text, citations, onOpen }: { text: string; citations: Citation[]; onOpen: (c: Citation) => void }) {
  const parts = text.split(/(\[[FD]\d{1,3}\])/g);
  return (
    <p className="whitespace-pre-wrap">
      {parts.map((p, i) => {
        const m = /^\[([FD]\d{1,3})\]$/.exec(p);
        const c = m && citations.find((x) => x.id === m[1]);
        if (!m) return <span key={i}>{p}</span>;
        return c ? <button key={i} type="button" onClick={() => onOpen(c)} className="mx-0.5 rounded bg-[var(--surface)] px-1 text-xs font-medium text-[var(--accent-strong)] underline-offset-2 hover:underline" aria-label={`Source ${m[1]}: ${c.title}`}>{m[1]}</button> : <span key={i} className="text-xs text-[var(--muted)]">{p}</span>;
      })}
    </p>
  );
}

export function AssistantChat({ threads, initialThreadId, canReindex, index, modelLabel, suggested }: { threads: Thread[]; initialThreadId: string | null; canReindex: boolean; index: { chunks: number; embedded: number } | null; modelLabel: string; suggested?: string[] }) {
  const ideas = suggested && suggested.length ? suggested : SUGGESTED;
  const router = useRouter();
  const [threadId, setThreadId] = useState<string | null>(initialThreadId);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<{ ok: boolean; text: string } | null>(null);
  const [source, setSource] = useState<{ c: Citation; preview?: Preview; error?: string } | null>(null);
  const [pending, start] = useTransition();
  const abort = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement | null>(null);

  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [msgs]);
  const current = useRef<string | null>(initialThreadId);
  useEffect(() => { current.current = threadId; }, [threadId]);
  useEffect(() => {
    // Opening another conversation from the sidebar (the URL changes). Our own new thread is already on screen.
    if (!initialThreadId || (initialThreadId === current.current && msgs.length > 0)) return;
    setThreadId(initialThreadId); setMsgs([]);
    start(async () => {
      const r = await loadThreadAction(initialThreadId);
      if (!r.ok) { setBanner({ ok: false, text: r.message }); return; }
      setMsgs(r.thread.messages.map((m) => ({ id: m.id, role: m.role as "user" | "assistant", content: m.content || (m.status === "ERROR" ? "This answer failed. Ask again." : ""), status: m.status, citations: (m.citations as Citation[]) ?? [], followUps: (m.followUps as string[]) ?? [], error: m.status === "ERROR" })));
    });
  }, [initialThreadId]);

  const open = (c: Citation) => {
    setSource({ c });
    if (c.kind === "document") start(async () => {
      const r = await sourcePreviewAction(c.documentId);
      setSource(r.ok ? { c, preview: r.source as unknown as Preview } : { c, error: r.message });
    });
  };

  async function send(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    setText(""); setBusy(true); setBanner(null);
    const local: Msg = { id: `u${Date.now()}`, role: "user", content: q, status: "COMPLETE", citations: [], followUps: [] };
    const reply: Msg = { id: `a${Date.now()}`, role: "assistant", content: "", status: "STREAMING", citations: [], followUps: [], pending: true };
    setMsgs((m) => [...m, local, reply]);
    const patch = (f: (m: Msg) => Msg) => setMsgs((all) => all.map((m) => (m.id === reply.id ? f(m) : m)));
    const ac = new AbortController(); abort.current = ac;
    try {
      const res = await fetch("/api/assistant/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: q, ...(threadId ? { threadId } : {}) }), signal: ac.signal });
      if (!res.ok || !res.body) throw new Error(res.status === 401 ? "Your session has expired. Sign in again." : "The assistant could not be reached.");
      const reader = res.body.getReader(), dec = new TextDecoder();
      let buf = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i: number;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line) continue;
          const ev = JSON.parse(line);
          if (ev.type === "meta") { if (!threadId) { setThreadId(ev.threadId); current.current = ev.threadId; router.replace(`/assistant?thread=${ev.threadId}`, { scroll: false }); } }
          else if (ev.type === "delta") patch((m) => ({ ...m, content: m.content + ev.text }));
          else if (ev.type === "final") patch((m) => ({ ...m, id: ev.messageId, content: ev.content, citations: ev.citations, followUps: ev.followUps, status: ev.status, notice: ev.notice, mode: ev.mode, pending: false }));
          else if (ev.type === "error") patch((m) => ({ ...m, content: ev.message, status: "ERROR", pending: false, error: true }));
        }
      }
    } catch (e) {
      const aborted = (e as Error).name === "AbortError";
      patch((m) => ({ ...m, content: aborted ? (m.content ? `${m.content}\n\n(stopped)` : "Stopped.") : (e as Error).message, pending: false, error: !aborted, status: aborted ? "COMPLETE" : "ERROR" }));
    } finally {
      setBusy(false); abort.current = null; router.refresh();
    }
  }

  const lastAnswer = [...msgs].reverse().find((m) => m.role === "assistant" && !m.pending);
  const evidence = lastAnswer?.citations ?? [];
  const newChat = () => { abort.current?.abort(); setThreadId(null); setMsgs([]); router.replace("/assistant", { scroll: false }); };
  const choose = (id: string) => { abort.current?.abort(); router.push(`/assistant?thread=${id}`); };

  return (
    // Editorial analyst (golden ratio): conversations 23.6% · analysis 47.2% · evidence 29.2% on wide screens.
    <div className="gr-trio">
      <aside className="space-y-3 text-sm" aria-label="Conversations">
        <p className="kicker border-t-2 border-[var(--ink)] pt-2">Conversations</p>
        <Button type="button" onClick={newChat} className="w-full">New conversation</Button>
        <ul className="space-y-1">
          {threads.length === 0 && <li className="text-[var(--muted)]">No conversations yet.</li>}
          {threads.map((t) => (
            <li key={t.id} className={`group flex items-center justify-between gap-1 border-l-2 px-2 py-1 ${t.id === threadId ? "border-[var(--ink)] bg-[var(--surface)] font-medium" : "border-transparent hover:bg-[var(--surface)]"}`}>
              <button type="button" className="min-w-0 flex-1 truncate text-left" onClick={() => choose(t.id)} title={t.title}>{t.title}</button>
              <button type="button" className="text-xs text-[var(--muted)] opacity-0 group-hover:opacity-100 focus:opacity-100" aria-label={`Delete ${t.title}`}
                onClick={() => start(async () => { const r = await deleteThreadAction(t.id); setBanner({ ok: r.ok, text: r.message ?? "" }); if (t.id === threadId) newChat(); router.refresh(); })}>Delete</button>
            </li>
          ))}
        </ul>
        {threads.length > 0 && (
          <button type="button" className="text-xs text-[var(--danger-ink)] underline" onClick={() => { if (confirm("Delete all your conversations? This cannot be undone.")) start(async () => { const r = await clearHistoryAction(); setBanner({ ok: r.ok, text: r.message ?? "" }); newChat(); router.refresh(); }); }}>Clear history</button>
        )}
        <div className="border-t border-[var(--line)] pt-2 text-xs text-[var(--muted)]">
          <p>Answers: {modelLabel}</p>
          {index && <p>Knowledge base: {index.chunks} passages, {index.embedded} with embeddings.</p>}
          {canReindex && <button type="button" disabled={pending} className="mt-1 underline" onClick={() => start(async () => { const r = await reindexAction(); setBanner({ ok: r.ok, text: r.message ?? "" }); router.refresh(); })}>{pending ? "Working…" : "Refresh knowledge base"}</button>}
        </div>
      </aside>

      <section className="flex min-h-[60vh] flex-col border-t-2 border-[var(--ink)] bg-[var(--surface-0)]" aria-label="Conversation">
        <div className="flex-1 space-y-4 overflow-y-auto p-4" aria-live="polite">
          {banner && <p role="status" className={`text-sm ${banner.ok ? "text-[var(--ok-ink)]" : "text-[var(--danger-ink)]"}`}>{banner.text}</p>}
          {msgs.length === 0 && !pending && (
            <div className="space-y-3 text-sm">
              <p className="text-[var(--muted)]">Ask about your sales, purchases, payments, GST, documents and trends. Figures come from your records; the assistant is read-only and cannot change anything.</p>
              <ul className="flex flex-wrap gap-2">{ideas.map((s) => <li key={s}><button type="button" className="min-h-11 border border-[var(--line)] bg-[var(--surface-0)] px-4 text-left text-[0.875rem] hover:border-[var(--ink)] sm:min-h-9" onClick={() => send(s)}>{s}</button></li>)}</ul>
            </div>
          )}
          {pending && msgs.length === 0 && <p className="text-sm text-[var(--muted)]">Loading conversation…</p>}
          {msgs.map((m) => (
            <article key={m.id} className={m.role === "user" ? "ml-auto max-w-[85%] rounded-lg bg-[var(--surface)] px-3 py-2 text-sm" : "max-w-full text-sm"}>
              {m.role === "user" ? <p className="whitespace-pre-wrap">{m.content}</p> : (
                <div className="space-y-2">
                  {m.pending && !m.content && <p className="text-[var(--muted)]">Looking up your records…</p>}
                  {m.content && (m.error ? <p role="alert" className="text-[var(--danger-ink)]">{m.content}</p> : <Cited text={m.content} citations={m.citations} onOpen={open} />)}
                  {m.status === "REFUSED" && <p className="text-xs text-[var(--muted)]">Read-only assistant: actions are done by you on the relevant page.</p>}
                  {m.notice && <p className="rounded border border-[var(--warn-line)] bg-[var(--warn-bg)] px-2 py-1 text-xs text-[var(--warn-ink)]">{m.notice}</p>}
                  {m.citations.length > 0 && (
                    <details className="text-xs"><summary className="cursor-pointer text-[var(--muted)]">Sources ({m.citations.length})</summary>
                      <ul className="mt-1 space-y-1">{m.citations.map((c) => (
                        <li key={c.id}><button type="button" className="text-left underline" onClick={() => open(c)}>[{c.id}] {c.title}{c.kind === "document" && c.page ? `, page ${c.page}` : ""}</button>
                          <span className="text-[var(--muted)]"> · {c.kind === "record" ? "database records" : "document (untrusted text)"}</span></li>))}
                      </ul>
                    </details>
                  )}
                  {m.followUps.length > 0 && !m.pending && (
                    <ul className="flex flex-wrap gap-2">{m.followUps.map((f) => <li key={f}><button type="button" className="border border-[var(--line)] px-2 py-0.5 text-xs hover:bg-[var(--surface)]" onClick={() => send(f)}>{f}</button></li>)}</ul>
                  )}
                </div>
              )}
            </article>
          ))}
          <div ref={end} />
        </div>
        <form className="flex gap-2 border-t border-[var(--line)] p-3" onSubmit={(e) => { e.preventDefault(); send(text); }}>
          <label htmlFor="ask" className="sr-only">Ask a question</label>
          <textarea id="ask" rows={2} maxLength={2000} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask about your business records…" className="min-h-[2.5rem] flex-1 resize-y rounded border border-[var(--line)] px-2 py-1 text-sm"
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); } }} />
          {busy ? <Button type="button" variant="ghost" onClick={() => abort.current?.abort()}>Stop</Button> : <Button type="submit" disabled={!text.trim()}>Ask</Button>}
        </form>
      </section>

      {/* Evidence column: the sources behind the latest answer, always visible beside it. */}
      <aside className="space-y-3 text-sm" aria-label="Evidence">
        <p className="kicker border-t-2 border-[var(--ink)] pt-2">Evidence / sources</p>
        {evidence.length === 0 ? (
          <p className="text-[0.8125rem] text-[var(--muted)]">The records and documents behind the latest answer appear here. Each answer links to the entries it came from.</p>
        ) : (
          <ol className="divide-y divide-[var(--line)] border-b border-[var(--line)]">
            {evidence.map((c) => (
              <li key={c.id} className="py-2">
                <button type="button" onClick={() => open(c)} className="w-full text-left hover:underline">
                  <span className="ref mr-2 text-[var(--brand)]">{c.id}</span><span className="font-medium">{c.title}</span>{c.kind === "document" && c.page ? <span className="text-[var(--muted)]">, page {c.page}</span> : null}
                </button>
                <p className="text-[0.75rem] text-[var(--muted)]">{c.kind === "record" ? `Database records · ${c.records.length} linked` : "Document text (untrusted, quoted as written)"}</p>
              </li>
            ))}
          </ol>
        )}
      </aside>

      {source && (
        <div role="dialog" aria-modal="true" aria-label="Source" className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-4" onClick={() => setSource(null)}>
          <div className="max-h-[80vh] w-full max-w-2xl overflow-y-auto border-t-2 border-[var(--ink)] bg-[var(--card)] p-4 text-sm shadow-lg" onClick={(e) => e.stopPropagation()}>
            <div className="mb-2 flex items-start justify-between gap-2"><h2 className="font-semibold">[{source.c.id}] {source.c.title}</h2><button type="button" onClick={() => setSource(null)} aria-label="Close" className="text-[var(--muted)]">Close</button></div>
            {source.c.kind === "record" ? (
              <div className="space-y-2">
                <p className="text-[var(--muted)]">Exact figures from a read-only database query ({source.c.tool.replaceAll("_", " ")}).</p>
                {source.c.records.length ? <ul className="list-disc pl-5">{source.c.records.map((r) => <li key={`${r.type}${r.id}`}>{r.href ? <a className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href={r.href}>{r.label}</a> : r.label} <span className="text-[var(--muted)]">({r.type})</span></li>)}</ul> : <p>No individual records to link.</p>}
              </div>
            ) : source.error ? <p className="text-[var(--danger-ink)]">{source.error}</p> : !source.preview ? <p className="text-[var(--muted)]">Loading…</p> : (
              <div className="space-y-2">
                <p className="text-xs text-[var(--muted)]">{source.preview.sourceType.toLowerCase().replaceAll("_", " ")} · version {source.preview.version} · sensitive identifiers are masked · document text is shown as quoted, untrusted content.{source.preview.href && <> <a className="font-medium text-[var(--brand)] underline-offset-2 hover:underline" href={source.preview.href}>Open original</a></>}</p>
                {source.preview.chunks.map((c) => <blockquote key={c.chunkIndex} className={`whitespace-pre-wrap border-l-2 pl-2 ${source.c.kind === "document" && c.page === source.c.page ? "border-[var(--accent)]" : "border-[var(--line)]"}`}>{c.page ? <span className="block text-xs text-[var(--muted)]">Page {c.page}</span> : null}{c.content}</blockquote>)}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
