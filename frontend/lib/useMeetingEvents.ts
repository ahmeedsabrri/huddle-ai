"use client";

import { useEffect, useRef } from "react";

import { wsUrl } from "./api";
import type { Segment } from "./types";

interface Handlers {
  onSegment?: (segment: Segment) => void;
  onEnded?: () => void;
  onSummaryReady?: () => void;
}

/** Live meeting events (transcript lines, meeting ended, summary ready). Reconnects on drop. */
export function useMeetingEvents(meetingId: string | null, handlers: Handlers) {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    if (!meetingId) return;
    let ws: WebSocket | null = null;
    let stopped = false;
    let retry: ReturnType<typeof setTimeout>;

    const connect = () => {
      ws = new WebSocket(wsUrl(`/ws/meetings/${meetingId}/events`));
      ws.onmessage = (event) => {
        const { type, data } = JSON.parse(event.data);
        if (type === "segment") ref.current.onSegment?.(data);
        else if (type === "meeting.ended") ref.current.onEnded?.();
        else if (type === "summary.ready" || type === "summary.failed") ref.current.onSummaryReady?.();
      };
      ws.onclose = () => {
        if (!stopped) retry = setTimeout(connect, 2000);
      };
    };
    connect();
    return () => {
      stopped = true;
      clearTimeout(retry);
      ws?.close();
    };
  }, [meetingId]);
}
