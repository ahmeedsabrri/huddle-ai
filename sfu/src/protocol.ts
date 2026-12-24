import type { WebSocket } from "ws";

/** Client → server request. The server answers with the same `id`. */
export interface Request {
  id: number;
  method: string;
  data?: any;
}

export function respond(ws: WebSocket, id: number, data: unknown) {
  send(ws, { id, ok: true, data });
}

export function fail(ws: WebSocket, id: number, error: string) {
  send(ws, { id, ok: false, error });
}

/** Server → client push message (no id). */
export function notify(ws: WebSocket, method: string, data: unknown) {
  send(ws, { method, data });
}

function send(ws: WebSocket, message: unknown) {
  if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
}
