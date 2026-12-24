"use client";

import { Loader2, Send, Sparkles } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { api, ApiError } from "@/lib/api";
import type { Answer, Segment } from "@/lib/types";

const COLORS = ["text-emerald-300", "text-sky-300", "text-amber-300", "text-pink-300", "text-violet-300"];

export function speakerColor(name: string) {
  let hash = 0;
  for (const ch of name) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  return COLORS[Math.abs(hash) % COLORS.length];
}

export function TranscriptPanel({ meetingId, segments }: { meetingId: string; segments: Segment[] }) {
  const bottom = useRef<HTMLDivElement>(null);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [segments.length]);

  async function ask(event: React.FormEvent) {
    event.preventDefault();
    if (!question.trim()) return;
    setAsking(true);
    try {
      setAnswer(await api.ask(meetingId, question.trim()));
    } catch (err) {
      setAnswer({ answer: err instanceof ApiError ? err.message : "Failed.", citations: [] });
    } finally {
      setAsking(false);
    }
  }

  return (
    <aside className="flex w-96 shrink-0 flex-col border-l border-ink-800 bg-ink-900/60">
      <div className="flex items-center gap-2 border-b border-ink-800 px-4 py-3 text-sm font-medium">
        <span className="size-2 animate-pulse rounded-full bg-red-500" /> Live transcript
      </div>
      <div className="scrollbar-thin flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {segments.length === 0 && (
          <p className="text-xs text-ink-500">
            Start talking — each sentence appears here a few seconds after it&apos;s spoken.
          </p>
        )}
        {segments.map((s) => (
          <div key={s.id} className="text-sm">
            <div className="mb-0.5 flex items-baseline gap-2 text-xs">
              <span className={`font-medium ${speakerColor(s.speaker_name)}`}>{s.speaker_name}</span>
              <span className="font-mono text-ink-500">{s.timestamp}</span>
            </div>
            <p className="leading-relaxed text-ink-100">{s.text}</p>
          </div>
        ))}
        <div ref={bottom} />
      </div>

      <div className="border-t border-ink-800 p-3">
        {answer && (
          <div className="mb-3 rounded-lg bg-ink-850 p-3 text-sm leading-relaxed text-ink-100">
            <Sparkles className="mb-1 size-3.5 text-accent" />
            {answer.answer}
          </div>
        )}
        <form onSubmit={ask} className="flex gap-2">
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder="Ask about the meeting so far…"
            className="flex-1 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm outline-none placeholder:text-ink-500 focus:border-accent"
          />
          <button disabled={asking} className="rounded-lg bg-accent-strong px-3 text-white hover:bg-accent disabled:opacity-50">
            {asking ? <Loader2 className="size-4 animate-spin" /> : <Send className="size-4" />}
          </button>
        </form>
      </div>
    </aside>
  );
}
