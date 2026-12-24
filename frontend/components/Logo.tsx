import { AudioLines } from "lucide-react";

export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-semibold tracking-tight ${className}`}>
      <span className="grid size-7 place-items-center rounded-lg bg-accent/15 text-accent">
        <AudioLines className="size-4" />
      </span>
      Huddle
    </span>
  );
}
