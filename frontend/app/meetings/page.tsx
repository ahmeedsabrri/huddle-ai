"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { ArrowRight, Loader2, Plus, Search, Video } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Header } from "@/components/Header";
import { StatusBadge } from "@/components/StatusBadge";
import { speakerColor } from "@/components/TranscriptPanel";
import { api } from "@/lib/api";
import { timeAgo } from "@/lib/format";
import type { Meeting } from "@/lib/types";
import { useMe } from "@/lib/useMe";

const input =
  "rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 text-sm outline-none placeholder:text-ink-500 focus:border-accent";

function href(m: Meeting) {
  return m.status === "scheduled" || m.status === "live" ? `/m/${m.code}` : `/meetings/${m.id}`;
}

export default function MeetingsPage() {
  const router = useRouter();
  const me = useMe();
  const [title, setTitle] = useState("");
  const [code, setCode] = useState("");
  const [query, setQuery] = useState("");
  const [submitted, setSubmitted] = useState("");

  const meetings = useQuery({ queryKey: ["meetings"], queryFn: api.meetings, enabled: !!me.data });
  const results = useQuery({
    queryKey: ["search", submitted],
    queryFn: () => api.search(submitted),
    enabled: !!submitted,
  });
  const create = useMutation({
    mutationFn: () => api.createMeeting(title.trim() || "Untitled meeting"),
    onSuccess: (m) => router.push(`/m/${m.code}`),
  });

  const joinCode = code.trim().split("/").pop()?.toLowerCase() ?? "";

  return (
    <div className="flex min-h-full flex-col">
      <Header user={me.data} />
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-10">
        <div className="grid gap-4 md:grid-cols-2">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              create.mutate();
            }}
            className="rounded-2xl border border-ink-800 bg-ink-900 p-5"
          >
            <h2 className="flex items-center gap-2 font-medium">
              <Video className="size-4 text-accent" /> New meeting
            </h2>
            <p className="mt-1 text-xs text-ink-500">Get a link to share. Huddle takes the notes.</p>
            <div className="mt-4 flex gap-2">
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Meeting title (optional)" className={`${input} flex-1`} />
              <button disabled={create.isPending} className="inline-flex items-center gap-1.5 rounded-lg bg-accent-strong px-4 text-sm font-medium text-white hover:bg-accent disabled:opacity-50">
                <Plus className="size-4" /> Start
              </button>
            </div>
          </form>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (joinCode) router.push(`/m/${joinCode}`);
            }}
            className="rounded-2xl border border-ink-800 bg-ink-900 p-5"
          >
            <h2 className="font-medium">Join a meeting</h2>
            <p className="mt-1 text-xs text-ink-500">Paste an invite link or a code like kqd-tmxw-pzh.</p>
            <div className="mt-4 flex gap-2">
              <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Code or link" className={`${input} flex-1 font-mono`} />
              <button disabled={!joinCode} className="inline-flex items-center gap-1.5 rounded-lg border border-ink-700 px-4 text-sm hover:bg-ink-800 disabled:opacity-50">
                Join <ArrowRight className="size-4" />
              </button>
            </div>
          </form>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            setSubmitted(query.trim());
          }}
          className="relative mt-10"
        >
          <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-500" />
          <input
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (!e.target.value) setSubmitted("");
            }}
            placeholder="Search everything that was said in your meetings…"
            className={`${input} w-full py-3 pl-10`}
          />
        </form>

        {submitted ? (
          <section className="mt-6">
            <h2 className="text-sm font-medium text-ink-300">Results for “{submitted}”</h2>
            {results.isLoading && <Loader2 className="mt-6 size-5 animate-spin text-ink-500" />}
            {results.data?.length === 0 && <p className="mt-4 text-sm text-ink-500">Nothing found.</p>}
            <ul className="mt-3 space-y-2">
              {results.data?.map((hit) => (
                <li key={hit.id}>
                  <Link href={`/meetings/${hit.meeting_id}#t-${hit.id}`} className="block rounded-xl border border-ink-800 bg-ink-900 p-4 hover:border-ink-700">
                    <div className="flex items-center gap-2 text-xs text-ink-500">
                      <span className="text-ink-300">{hit.meeting_title}</span>·
                      <span className={speakerColor(hit.speaker_name)}>{hit.speaker_name}</span>·
                      <span className="font-mono">{hit.timestamp}</span>
                    </div>
                    <p className="mt-1.5 text-sm text-ink-100">{hit.text}</p>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <section className="mt-6">
            <h2 className="text-sm font-medium text-ink-300">Your meetings</h2>
            {meetings.isLoading && <Loader2 className="mt-6 size-5 animate-spin text-ink-500" />}
            {meetings.data?.length === 0 && (
              <p className="mt-4 text-sm text-ink-500">No meetings yet. Start one above.</p>
            )}
            <ul className="mt-3 grid gap-2">
              {meetings.data?.map((m) => (
                <li key={m.id}>
                  <Link href={href(m)} className="flex items-center gap-4 rounded-xl border border-ink-800 bg-ink-900 px-4 py-3 hover:border-ink-700">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{m.title}</p>
                      <p className="mt-0.5 text-xs text-ink-500">
                        {m.is_host ? "You hosted" : `Hosted by ${m.host_name}`} · {timeAgo(m.started_at ?? m.created_at)}
                      </p>
                    </div>
                    <StatusBadge status={m.status} />
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        )}
      </main>
    </div>
  );
}
