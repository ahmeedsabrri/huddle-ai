"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import {
  CheckCircle2,
  ChevronRight,
  CircleHelp,
  Gavel,
  ListChecks,
  Loader2,
  RefreshCw,
  Send,
  Sparkles,
} from "lucide-react";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";

import { Header } from "@/components/Header";
import { StatusBadge } from "@/components/StatusBadge";
import { speakerColor } from "@/components/TranscriptPanel";
import { api, ApiError } from "@/lib/api";
import type { Answer, Segment } from "@/lib/types";
import { useMe } from "@/lib/useMe";

function duration(start: string | null, end: string | null) {
  if (!start || !end) return null;
  const minutes = Math.round((new Date(end).getTime() - new Date(start).getTime()) / 60000);
  return minutes < 1 ? "under a minute" : `${minutes} min`;
}

function Section({ icon: Icon, title, items }: { icon: typeof Gavel; title: string; items: string[] }) {
  if (!items.length) return null;
  return (
    <section>
      <h3 className="flex items-center gap-2 text-sm font-medium text-ink-300">
        <Icon className="size-4 text-accent" /> {title}
      </h3>
      <ul className="mt-2 space-y-1.5">
        {items.map((item, i) => (
          <li key={i} className="flex gap-2 text-sm leading-relaxed text-ink-100">
            <span className="mt-2 size-1 shrink-0 rounded-full bg-ink-500" />
            {item}
          </li>
        ))}
      </ul>
    </section>
  );
}

function jumpTo(segment: Segment) {
  const el = document.getElementById(`t-${segment.id}`);
  el?.scrollIntoView({ behavior: "smooth", block: "center" });
  el?.classList.add("bg-accent/10");
  setTimeout(() => el?.classList.remove("bg-accent/10"), 1800);
}

export default function MeetingSummaryPage() {
  const { id } = useParams<{ id: string }>();
  const me = useMe();
  const queryClient = useQueryClient();
  const [question, setQuestion] = useState("");
  const [filter, setFilter] = useState("");

  const meeting = useQuery({
    queryKey: ["meeting", id],
    queryFn: () => api.meeting(id),
    enabled: !!me.data,
    refetchInterval: (q) => (q.state.data?.status === "processing" ? 2500 : false),
  });
  const transcript = useQuery({
    queryKey: ["transcript", id],
    queryFn: () => api.transcript(id),
    enabled: !!me.data,
  });
  const usage = useQuery({
    queryKey: ["usage", id, meeting.data?.status],
    queryFn: () => api.usage(id),
    enabled: !!meeting.data,
  });
  const ask = useMutation<Answer, ApiError, string>({ mutationFn: (q) => api.ask(id, q) });
  const regenerate = useMutation({
    mutationFn: () => api.regenerate(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["meeting", id] }),
  });

  // Deep links from search results: /meetings/<id>#t-<segment id>
  useEffect(() => {
    if (!transcript.data || !window.location.hash.startsWith("#t-")) return;
    const segmentId = Number(window.location.hash.slice(3));
    const segment = transcript.data.find((s) => s.id === segmentId);
    if (segment) setTimeout(() => jumpTo(segment), 300);
  }, [transcript.data]);

  const m = meeting.data;
  const s = m?.summary;
  const lines = (transcript.data ?? []).filter(
    (seg) => !filter || seg.text.toLowerCase().includes(filter.toLowerCase()),
  );

  return (
    <div className="flex h-full flex-col">
      <Header user={me.data}>
        {m && (
          <>
            <ChevronRight className="size-4 text-ink-700" />
            <span className="truncate text-ink-100">{m.title}</span>
          </>
        )}
      </Header>

      {!m ? (
        <div className="grid flex-1 place-items-center">
          {meeting.error ? <p className="text-sm text-ink-300">Meeting not found.</p> : <Loader2 className="size-6 animate-spin text-ink-500" />}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {/* Summary column */}
          <main className="scrollbar-thin min-w-0 flex-1 overflow-y-auto">
            <div className="mx-auto max-w-3xl px-6 py-8">
              <div className="flex flex-wrap items-center gap-3">
                <StatusBadge status={m.status} />
                <span className="text-xs text-ink-500">
                  {m.started_at && new Date(m.started_at).toLocaleString()}
                  {duration(m.started_at, m.ended_at) && ` · ${duration(m.started_at, m.ended_at)}`}
                  {m.participants.length > 0 && ` · ${m.participants.join(", ")}`}
                </span>
                {m.is_host && (m.status === "ready" || m.status === "failed") && (
                  <button
                    onClick={() => regenerate.mutate()}
                    className="ml-auto inline-flex items-center gap-1.5 text-xs text-ink-500 hover:text-ink-100"
                  >
                    <RefreshCw className="size-3.5" /> Regenerate summary
                  </button>
                )}
              </div>
              <h1 className="mt-3 text-3xl font-semibold tracking-tight">{m.title}</h1>

              {m.status === "processing" && (
                <div className="mt-8 flex items-center gap-3 rounded-xl border border-ink-800 bg-ink-900 p-5 text-sm text-ink-300">
                  <Loader2 className="size-5 animate-spin text-accent" />
                  Writing the summary, decisions and action items…
                </div>
              )}
              {m.status === "failed" && (
                <p className="mt-8 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">
                  Summary failed: {m.error}
                </p>
              )}
              {(m.status === "live" || m.status === "scheduled") && (
                <p className="mt-8 text-sm text-ink-300">The summary will appear here when the meeting ends.</p>
              )}

              {s && m.status === "ready" && (
                <div className="mt-8 space-y-8">
                  <section className="rounded-2xl border border-ink-800 bg-ink-900 p-5">
                    <h2 className="flex items-center gap-2 text-sm font-medium text-accent">
                      <Sparkles className="size-4" /> AI summary
                    </h2>
                    <p className="mt-2 leading-7 text-ink-100">{s.summary}</p>
                  </section>

                  {s.action_items.length > 0 && (
                    <section>
                      <h3 className="flex items-center gap-2 text-sm font-medium text-ink-300">
                        <ListChecks className="size-4 text-accent" /> Action items
                      </h3>
                      <ul className="mt-2 divide-y divide-ink-800 rounded-xl border border-ink-800">
                        {s.action_items.map((item, i) => (
                          <li key={i} className="flex items-start gap-3 px-4 py-3">
                            <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-ink-500" />
                            <div className="min-w-0 flex-1 text-sm">
                              <p className="text-ink-100">{item.task}</p>
                              <p className="mt-0.5 text-xs text-ink-500">
                                {item.owner ?? "Unassigned"}
                                {item.due && ` · due ${item.due}`}
                              </p>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </section>
                  )}

                  <Section icon={Gavel} title="Decisions" items={s.decisions} />
                  <Section icon={Sparkles} title="Key points" items={s.key_points} />
                  <Section icon={CircleHelp} title="Open questions" items={s.open_questions} />
                </div>
              )}

              {/* Ask */}
              <section className="mt-10">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (question.trim()) ask.mutate(question.trim());
                  }}
                  className="flex gap-2"
                >
                  <input
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    placeholder="Ask anything about this meeting — e.g. what did we decide about the launch?"
                    className="flex-1 rounded-xl border border-ink-700 bg-ink-900 px-4 py-3 text-sm outline-none placeholder:text-ink-500 focus:border-accent"
                  />
                  <button disabled={ask.isPending} className="rounded-xl bg-accent-strong px-4 text-white hover:bg-accent disabled:opacity-50">
                    {ask.isPending ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
                  </button>
                </form>
                {ask.data && (
                  <div className="mt-3 rounded-xl bg-ink-850 p-4 text-sm leading-relaxed">
                    <p>{ask.data.answer}</p>
                    {ask.data.citations.length > 0 && (
                      <div className="mt-3 flex flex-wrap gap-1.5">
                        {ask.data.citations.map((c) => (
                          <button key={c.id} onClick={() => jumpTo(c)} className="rounded-md bg-accent/15 px-2 py-0.5 font-mono text-xs text-accent hover:bg-accent/25">
                            {c.timestamp} · {c.speaker_name}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )}
                {ask.error && <p className="mt-2 text-sm text-red-400">{ask.error.message}</p>}
              </section>

              {usage.data && usage.data.by_kind.length > 0 && (
                <p className="mt-10 text-[11px] text-ink-500">
                  AI usage:{" "}
                  {usage.data.by_kind
                    .map((r) => `${r.kind} ${r.calls}× (avg ${r.avg_latency_ms} ms)`)
                    .join(" · ")}{" "}
                  · total ${usage.data.total_cost_usd.toFixed(4)}
                </p>
              )}
            </div>
          </main>

          {/* Transcript column */}
          <aside className="hidden w-[26rem] shrink-0 flex-col border-l border-ink-800 bg-ink-900/50 lg:flex">
            <div className="border-b border-ink-800 p-3">
              <input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder={`Filter transcript (${transcript.data?.length ?? 0} lines)`}
                className="w-full rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm outline-none placeholder:text-ink-500 focus:border-accent"
              />
            </div>
            <div className="scrollbar-thin flex-1 space-y-1 overflow-y-auto p-3">
              {lines.map((seg) => (
                <div key={seg.id} id={`t-${seg.id}`} className={clsx("rounded-lg px-2 py-1.5 transition-colors")}>
                  <div className="flex items-baseline gap-2 text-xs">
                    <span className={`font-medium ${speakerColor(seg.speaker_name)}`}>{seg.speaker_name}</span>
                    <span className="font-mono text-ink-500">{seg.timestamp}</span>
                  </div>
                  <p className="text-sm leading-relaxed text-ink-100">{seg.text}</p>
                </div>
              ))}
              {transcript.data?.length === 0 && <p className="p-2 text-xs text-ink-500">No transcript.</p>}
            </div>
          </aside>
        </div>
      )}
    </div>
  );
}
