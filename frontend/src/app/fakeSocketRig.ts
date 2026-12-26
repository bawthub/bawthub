/** A WebSocket the test opens, feeds and drops by hand (tests only). */
export class FakeSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  /** Every socket the page dialled, in order. */
  static all: FakeSocket[] = [];
  readyState: number = FakeSocket.CONNECTING;
  sent: Record<string, unknown>[] = [];
  onopen: ((event: Event) => void) | null = null;
  onclose: ((event: Event) => void) | null = null;
  onmessage: ((event: Event) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;

  constructor(readonly url: string, readonly protocols: string[] = []) {
    super();
    FakeSocket.all.push(this);
  }

  send(data: string): void { this.sent.push(JSON.parse(data)); }

  open(): void {
    this.readyState = FakeSocket.OPEN;
    this.emit("open", {});
  }
  receive(message: Record<string, unknown>): void { this.emit("message", { data: JSON.stringify(message) }); }
  drop(code: number, reason = ""): void {
    if (this.readyState === FakeSocket.CLOSED) return;
    this.readyState = FakeSocket.CLOSED;
    this.emit("close", { code, reason });
  }
  /** A browser reports the close of a socket the page closed itself too, a moment later. */
  close(): void {
    if (this.readyState >= FakeSocket.CLOSING) return;
    this.readyState = FakeSocket.CLOSING;
    soon(() => this.drop(1000));
  }

  private emit(type: "open" | "close" | "message", fields: object): void {
    const event = Object.assign(new RealEvent(type), fields);
    this.dispatchEvent(event);
    this[`on${type}`]?.(event);
  }
}
/** Node's own Event: tests replace the global with happy-dom's, which Node's EventTarget refuses. */
const RealEvent = Event;
/** A task of its own, as in a browser, whatever clock the test runs on. */
const soon = setImmediate;
