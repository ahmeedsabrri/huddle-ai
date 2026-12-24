export interface User {
  id: string;
  email: string;
  name: string;
}

export type MeetingStatus = "scheduled" | "live" | "processing" | "ready" | "failed";

export interface Meeting {
  id: string;
  code: string;
  title: string;
  status: MeetingStatus;
  host_id: string;
  host_name: string;
  started_at: string | null;
  ended_at: string | null;
  created_at: string;
  is_host: boolean;
}

export interface ActionItem {
  task: string;
  owner: string | null;
  due: string | null;
}

export interface Summary {
  title: string;
  summary: string;
  key_points: string[];
  decisions: string[];
  action_items: ActionItem[];
  open_questions: string[];
  parts?: number;
}

export interface MeetingDetail extends Meeting {
  summary: Summary | null;
  error: string;
  participants: string[];
}

export interface Segment {
  id: number;
  speaker_id: string | null;
  speaker_name: string;
  start_ms: number;
  end_ms: number;
  timestamp: string;
  text: string;
}

export interface SearchHit extends Segment {
  meeting_id: string;
  meeting_title: string;
  score: number;
}

export interface Answer {
  answer: string;
  citations: Segment[];
}

export interface Usage {
  by_kind: {
    kind: string;
    calls: number;
    audio_seconds: number;
    tokens: number;
    avg_latency_ms: number;
    cost_usd: number;
  }[];
  total_cost_usd: number;
}
