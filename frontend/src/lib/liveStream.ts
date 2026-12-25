/**
 * TASK-4022: opens one of the server's event streams for this tab.
 *
 * On HTTP/1.1 a browser shares about six connections per server between all
 * its tabs, so with an EventSource in each, the seventh tab hangs. There the
 * same stream is read over a WebSocket, which has its own, far higher limit
 * (`server/lib/streamSocket.ts`). HTTP/2 carries every stream on one connection.
 */

/** The parts of EventSource the app uses. `readyState` has EventSource's values. */
export interface LiveStream {
  readonly readyState: number;
  onerror: ((event: Event) => void) | null;
  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void;
  close(): void;
}

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 2;
/** The wait browsers use before an EventSource redials. */
const RETRY_MS = 3_000;
/** A proxy can swallow the upgrade without answering it; browsers would wait minutes. */
const DIAL_MS = 10_000;
/** A socket opened on this page, so a failed dial means the server is away, not that sockets are refused. */
let socketsWork = false;

function sharesFewConnections(): boolean {
  if (typeof WebSocket === "undefined") return false;
  if (location.protocol === "http:") return true;
  const [page] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  return page?.nextHopProtocol === "http/1.1";
}

export function openLiveStream(url: string): LiveStream {
  return sharesFewConnections() ? new SocketStream(url) : new EventSource(url);
}

class SocketStream implements LiveStream {
  readyState = CONNECTING;
  onerror: ((event: Event) => void) | null = null;
  private listeners = new Map<string, Array<(event: MessageEvent<string>) => void>>();
  private socket: WebSocket | null = null;
  /** Only where sockets are refused, e.g. by a proxy that doesn't pass them on. */
  private fallback: EventSource | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly url: string) {
    this.dial();
  }

  addEventListener(type: string, listener: (event: MessageEvent<string>) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    if (type !== "error") this.fallback?.addEventListener(type, listener);
  }

  close(): void {
    this.readyState = CLOSED;
    if (this.retry) clearTimeout(this.retry);
    this.socket?.close();
    this.fallback?.close();
  }

  private dial(): void {
    this.readyState = CONNECTING;
    const target = new URL(this.url, location.href);
    target.protocol = target.protocol === "https:" ? "wss:" : "ws:";
    let socket: WebSocket;
    try {
      socket = new WebSocket(target);
    } catch {
      this.fallBack();
      return;
    }
    this.socket = socket;
    let buffered = "";
    const deadline = setTimeout(() => socket.close(), DIAL_MS); // reported by onclose
    socket.onopen = () => {
      clearTimeout(deadline);
      socketsWork = true;
      if (this.readyState === CLOSED) return;
      this.readyState = OPEN;
    };
    socket.onmessage = (message: MessageEvent<string>) => {
      const blocks = (buffered + message.data).split("\n\n");
      buffered = blocks.pop()!;
      for (const block of blocks) this.deliver(block);
    };
    socket.onclose = () => {
      clearTimeout(deadline);
      if (this.readyState === CLOSED) return;
      if (!socketsWork) {
        this.fallBack();
        return;
      }
      this.readyState = CONNECTING;
      this.retry = setTimeout(() => this.dial(), RETRY_MS);
      this.fail(new Event("error"));
    };
  }

  private fallBack(): void {
    const source = new EventSource(this.url);
    this.fallback = source;
    for (const [type, listeners] of this.listeners) {
      if (type !== "error") for (const listener of listeners) source.addEventListener(type, listener);
    }
    source.onopen = () => { this.readyState = OPEN; };
    source.onerror = (event) => {
      this.readyState = source.readyState;
      this.fail(event);
    };
  }

  private fail(event: Event): void {
    this.onerror?.(event);
    this.emit("error", event as MessageEvent<string>);
  }

  private deliver(block: string): void {
    let type = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) type = line.slice(6).trim();
      else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
    if (data.length) this.emit(type, new MessageEvent(type, { data: data.join("\n") }));
  }

  private emit(type: string, event: MessageEvent<string>): void {
    for (const listener of this.listeners.get(type) ?? []) {
      if (this.readyState === CLOSED && type !== "error") return;
      listener(event);
    }
  }
}
