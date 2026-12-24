import type { Answer, Meeting, MeetingDetail, SearchHit, Segment, Usage, User } from "./types";

export class ApiError extends Error {
  constructor(
    public status: number,
    public data: unknown,
  ) {
    const detail = (data as { detail?: unknown } | null)?.detail;
    const message =
      typeof detail === "string"
        ? detail
        : Array.isArray(detail) && detail[0]?.msg
          ? String(detail[0].msg)
          : `Request failed (${status})`;
    super(message);
  }
}

let refreshing: Promise<boolean> | null = null;

/** Refresh the access token once, shared by all requests that got a 401. */
export function refreshSession(): Promise<boolean> {
  refreshing ??= fetch("/api/auth/refresh", { method: "POST", credentials: "same-origin" })
    .then((res) => res.ok)
    .catch(() => false)
    .finally(() => {
      refreshing = null;
    });
  return refreshing;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const doFetch = () =>
    fetch(`/api${path}`, {
      credentials: "same-origin",
      ...init,
      headers: init.body ? { "Content-Type": "application/json", ...init.headers } : init.headers,
    });
  let res = await doFetch();
  if (res.status === 401 && !path.startsWith("/auth/") && (await refreshSession())) {
    res = await doFetch();
  }
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, data);
  return data as T;
}

const post = <T>(path: string, body?: unknown) =>
  request<T>(path, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

export const api = {
  me: () => request<User>("/auth/me"),
  login: (email: string, password: string) => post<User>("/auth/login", { email, password }),
  register: (email: string, password: string, name: string) =>
    post<User>("/auth/register", { email, password, name }),
  logout: () => post<void>("/auth/logout"),

  meetings: () => request<Meeting[]>("/meetings"),
  createMeeting: (title: string) => post<Meeting>("/meetings", { title }),
  meetingByCode: (code: string) => request<Meeting>(`/meetings/by-code/${code}`),
  join: (code: string) =>
    post<{ meeting: Meeting; room_token: string; signal_url: string }>(`/meetings/by-code/${code}/join`),
  meeting: (id: string) => request<MeetingDetail>(`/meetings/${id}`),
  transcript: (id: string) => request<Segment[]>(`/meetings/${id}/transcript`),
  endMeeting: (id: string) => post<Meeting>(`/meetings/${id}/end`),
  regenerate: (id: string) => post<Meeting>(`/meetings/${id}/summarize`),
  ask: (id: string, question: string) => post<Answer>(`/meetings/${id}/ask`, { question }),
  usage: (id: string) => request<Usage>(`/meetings/${id}/usage`),
  deleteMeeting: (id: string) => request<void>(`/meetings/${id}`, { method: "DELETE" }),
  search: (q: string) => request<SearchHit[]>(`/search?q=${encodeURIComponent(q)}`),
};

export function wsUrl(path: string): string {
  const scheme = window.location.protocol === "https:" ? "wss" : "ws";
  return `${scheme}://${window.location.host}${path}`;
}
