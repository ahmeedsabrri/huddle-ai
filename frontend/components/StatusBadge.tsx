import clsx from "clsx";

import type { MeetingStatus } from "@/lib/types";

const STYLES: Record<MeetingStatus, string> = {
  scheduled: "bg-ink-800 text-ink-300",
  live: "bg-red-500/15 text-red-300",
  processing: "bg-amber-500/15 text-amber-300",
  ready: "bg-accent/15 text-accent",
  failed: "bg-red-500/15 text-red-300",
};

const LABELS: Record<MeetingStatus, string> = {
  scheduled: "Not started",
  live: "● Live",
  processing: "Summarising…",
  ready: "Summary ready",
  failed: "Summary failed",
};

export function StatusBadge({ status }: { status: MeetingStatus }) {
  return (
    <span className={clsx("rounded-full px-2 py-0.5 text-[11px] font-medium", STYLES[status])}>
      {LABELS[status]}
    </span>
  );
}
