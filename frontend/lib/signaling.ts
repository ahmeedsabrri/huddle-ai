/** Request/response over one WebSocket, plus server push notifications. */
type Handler = (data: any) => void;

export class Signaling {
  private ws: WebSocket;
  private nextId = 1;
  private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
  private handlers = new Map<string, Handler>();
  readonly ready: Promise<void>;
  onClose?: (event: CloseEvent) => void;

  constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ready = new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error("Could not reach the media server"));
    });
    this.ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id !== undefined) {
        const waiter = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.ok) waiter?.resolve(msg.data);
        else waiter?.reject(new Error(msg.error));
      } else {
        this.handlers.get(msg.method)?.(msg.data);
      }
    };
    this.ws.onclose = (event) => {
      for (const waiter of this.pending.values()) waiter.reject(new Error("Disconnected"));
      this.pending.clear();
      this.onClose?.(event);
    };
  }

  request<T = any>(method: string, data?: unknown): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, data }));
    });
  }

  on(method: string, handler: Handler) {
    this.handlers.set(method, handler);
  }

  close() {
    this.onClose = undefined;
    this.ws.close();
  }
}
