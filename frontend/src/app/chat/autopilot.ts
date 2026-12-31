/**
 * Autopilot navigation (TASK-2626): a bot's `ui_navigate` tool call moves this
 * tab's app page beside that bot's chat, or leaves the user in place and lets
 * the tool card in chat offer the link. Each tab reports what it did so the
 * bot never claims a move that didn't happen.
 */
import { chatRouteBot } from "@/lib/botRoute";
import { supportsWorkspaceSplit } from "@/lib/workspaceRoutes";
import { artifactPopupOnTop, readArtifactPopup } from "@/lib/artifactPopupUrl";
import { artifactIdFromLink } from "@/lib/playgroundPath";
import { isTaskRef, normalizeTaskRef } from "@/lib/taskLink";
import { readTaskModalParam } from "@/app/tasks/taskModalUrl";

export interface UiNavigateEvent {
  _type: "ui_navigate";
  request_id: string;
  bot_id: string;
  /** Page to open; empty when `task` is given. */
  path: string;
  /** TASK-N or cuid: open that card's popup over the current page instead (TASK-3705). */
  task?: string | null;
  reason?: string | null;
  /** Server time (seconds) and lifetime, so a replayed frame is dropped. */
  ts: number;
  expires_in: number;
  /** The user is on a live call with this bot, so only that call's device answers (TASK-4510). */
  on_call?: boolean;
  /** The user typed the request in this message: only the window that sent it answers (TASK-4913). */
  message_id?: string | null;
}

export type AutopilotDecision = "navigate" | "offer" | "ignore";

export interface AutopilotView {
  /** This tab's current route. */
  pathname: string;
  wide: boolean;
  pinnedBot: string | null;
  autopilotOff: readonly string[];
  /** Bot of the live call this window runs itself. */
  callHere?: string | null;
  /** Bot of the live call another window on this computer runs. */
  callBeside?: string | null;
  /** Whether this window sent the message. */
  sentHere?: (messageId: string) => boolean;
}

/**
 * Route part of an in-app path (`/tasks?x#y` → `/tasks`); null for anything
 * else. Dot and empty segments (raw or percent-encoded) and encoded separators
 * are refused, so the route classified here is the one the router commits
 * (`/tasks/../voice` would otherwise pass as a tasks page).
 */
export function routeOf(path: string): string | null {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("\\")) {
    return null;
  }
  const route = path.split(/[?#]/, 1)[0] || "/";
  if (/%2f|%5c/i.test(route)) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(route);
  } catch {
    return null;
  }
  const segments = decoded.split("/").slice(1);
  if (segments.some((s) => s === "." || s === "..") || segments.slice(0, -1).includes("")) return null;
  if ([...decoded].some((ch) => ch === "\\" || ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) return null;
  if (decoded === "/api" || decoded.startsWith("/api/")) return null;
  return route;
}

/** The event's task ref when it asks for a card popup; null otherwise. */
export function taskOf(event: Pick<UiNavigateEvent, "task">): string | null {
  const task = typeof event.task === "string" ? event.task.trim() : "";
  return task && isTaskRef(task) ? normalizeTaskRef(task) : null;
}

/** The Playground item the event's path names, which opens as a popup too (TASK-4144). */
export function artifactOf(event: Pick<UiNavigateEvent, "path">): string | null {
  return routeOf(event.path) ? artifactIdFromLink(event.path) : null;
}

/** Whether `search` shows the popup for the Playground item `id`. */
export function showsArtifactPopup(search: string, id: string): boolean {
  return readArtifactPopup(search) === id && artifactPopupOnTop(search);
}

/**
 * Whether `search` shows the popup for `task`. A cuid is rewritten to its
 * TASK-N once the card loads, so any TASK-N counts for a cuid request.
 */
export function showsTaskPopup(search: string, task: string): boolean {
  const ref = readTaskModalParam(search);
  if (!ref) return false;
  return ref === task || (!/^TASK-/.test(task) && /^TASK-\d+$/.test(ref));
}

/**
 * Whether this tab shows `bot`'s chat right now: the URL chat, or the pinned
 * chat on a wide screen. Saved extra panes don't count, because the window may
 * not have room to mount them.
 */
export function showsChat(bot: string, view: AutopilotView): boolean {
  const routeBot = chatRouteBot(view.pathname);
  if (routeBot === bot) return true;
  return view.wide && view.pinnedBot === bot
    && (routeBot !== null || supportsWorkspaceSplit(view.pathname));
}

/** Whether the page at `route` leaves room for `bot`'s chat beside it: a split page, or another bot's chat (TASK-4913). */
function sitsBeside(route: string, bot: string): boolean {
  const other = chatRouteBot(route);
  return other ? other !== bot : supportsWorkspaceSplit(route);
}

/**
 * Move only a wide tab already showing the bot's chat, with autopilot on, to a
 * page that can sit beside it (so the chat stays). Narrow tabs and pages that
 * would replace the chat get the link instead. Tabs not showing the chat ignore it.
 * A bot moves the page only as the pinned chat, or as the open chat when
 * nothing is pinned (it then becomes the pin); it never replaces another
 * bot's pin.
 *
 * TASK-4510: the window running a live call with the bot obeys at any width and
 * on any page, since a caller can't tap a link and the call goes on across
 * pages. The user's other devices then stay out of it.
 *
 * TASK-4913: a typed request is about the window it was typed in, so every other
 * window leaves it alone, the call's own included.
 */
export function decideAutopilot(event: Pick<UiNavigateEvent, "bot_id" | "path" | "task" | "on_call" | "message_id">, view: AutopilotView): AutopilotDecision {
  if (event.message_id && !view.sentHere?.(event.message_id)) return "ignore";
  if (view.callHere === event.bot_id) {
    if (!taskOf(event) && !routeOf(event.path)) return "ignore";
    return view.autopilotOff.includes(event.bot_id) ? "offer" : "navigate";
  }
  if (event.on_call && !event.message_id && view.callBeside !== event.bot_id) return "ignore";
  if (taskOf(event) || artifactOf(event)) {
    // A popup opens over the current page, so the chat stays put and
    // the pin is irrelevant; a narrow tab still gets the link.
    if (!showsChat(event.bot_id, view)) return "ignore";
    return !view.wide || view.autopilotOff.includes(event.bot_id) ? "offer" : "navigate";
  }
  const route = routeOf(event.path);
  if (!route || !showsChat(event.bot_id, view)) return "ignore";
  if (!view.wide || view.autopilotOff.includes(event.bot_id)) return "offer";
  if (view.pinnedBot !== null && view.pinnedBot !== event.bot_id) return "offer";
  return sitsBeside(route, event.bot_id) ? "navigate" : "offer";
}

export type AckOutcome = "claimed" | "navigated" | "released" | "offered" | "no_page";

export interface AutopilotDeps {
  /** This tab's live state, read fresh on every call. */
  view: () => AutopilotView;
  /** Report to the server, with the page the outcome is about; true only when it accepted. */
  ack: (outcome: AckOutcome, path?: string) => Promise<boolean>;
  /** The page this path ends on after redirects; null when the app has none. */
  resolvePage: (path: string) => Promise<string | null> | string | null;
  pin: (bot: string) => void;
  /** Navigate; resolves once the page has had time to settle. */
  push: (path: string) => Promise<void> | void;
  /** Open a task popup in place; resolves once the URL carries it or gives up. */
  openTask: (task: string) => Promise<void> | void;
  /** The same for a Playground item. */
  openArtifact: (id: string) => Promise<void> | void;
  /** The full URL the router committed: pathname + search + hash. */
  location: () => string;
}

export type AutopilotResult = "ignored" | "offered" | "refused" | "released" | "navigated" | "no_page";

/**
 * Carry out one `ui_navigate` request. A move is two-phase: claim it, then
 * re-check the live tab (the user may have navigated, unpinned, switched
 * autopilot off or narrowed the window while the claim was in flight) and
 * move only if it still holds. A moved address is followed first, so the split
 * and popup rules see the real page. Only a move observed in the committed
 * route is reported `navigated`, with the page the tab ended on; anything else
 * releases the claim.
 */
export async function runAutopilot(request: UiNavigateEvent, deps: AutopilotDeps): Promise<AutopilotResult> {
  const before = deps.view();
  const startUrl = deps.location();
  if (decideAutopilot(request, before) === "ignore") return "ignored";
  const task = taskOf(request);
  const page = task ? "" : await deps.resolvePage(request.path);
  if (page === null) {
    void deps.ack("no_page");
    return "no_page";
  }
  const event = { ...request, path: page };
  const artifact = task ? null : artifactOf(event);
  if (decideAutopilot(event, before) !== "navigate") {
    void deps.ack("offered", page || undefined);
    return "offered";
  }
  if (!(await deps.ack("claimed"))) return "refused";
  const now = deps.view();
  // Anything the user did meanwhile wins: any URL change (search and hash
  // included), any pin change (an unpin on the bot's own chat must not read
  // as "nothing pinned, auto-pin"), or losing eligibility.
  if (deps.location() !== startUrl || now.pinnedBot !== before.pinnedBot
      || decideAutopilot(event, now) !== "navigate") {
    void deps.ack("released");
    return "released";
  }
  if (task || artifact) {
    if (task) await deps.openTask(task);
    else if (artifact) await deps.openArtifact(artifact);
    const url = new URL(deps.location(), "http://app.invalid");
    const shown = task ? showsTaskPopup(url.search, task) : !!artifact && showsArtifactPopup(url.search, artifact);
    const moved = url.pathname === before.pathname && shown;
    void deps.ack(moved ? "navigated" : "released");
    return moved ? "navigated" : "released";
  }
  // Pin the open chat beside a page that has room for it; a phone just moves.
  if (before.wide && before.pinnedBot === null && showsChat(event.bot_id, before)
      && sitsBeside(routeOf(event.path) ?? "", event.bot_id)) deps.pin(event.bot_id);
  await deps.push(event.path);
  const ended = deps.location();
  if (ended === startUrl && ended !== committedForm(event.path)) {
    void deps.ack("released");
    return "released";
  }
  void deps.ack("navigated", ended);
  return "navigated";
}

/** `path` as the browser's location reports it once committed (percent-encoding applied). */
export function committedForm(path: string): string {
  const url = new URL(path, "http://app.invalid");
  return url.pathname + url.search + url.hash;
}

/** False for a frame replayed after its lifetime (stream resume after sleep). */
export function isFresh(event: Pick<UiNavigateEvent, "ts" | "expires_in">, nowMs: number): boolean {
  if (typeof event.ts !== "number" || typeof event.expires_in !== "number") return false;
  return nowMs / 1000 - event.ts <= event.expires_in;
}

export function isUiNavigateEvent(value: unknown): value is UiNavigateEvent {
  const v = value as Partial<UiNavigateEvent> | null;
  return !!v && v._type === "ui_navigate" && typeof v.request_id === "string"
    && typeof v.bot_id === "string"
    && (typeof v.path === "string" || (typeof v.task === "string" && v.task.length > 0));
}

/**
 * Report this tab's outcome. True only when the server accepted it: a tab
 * sends "claimed" *before* moving and moves only on true, so a request the
 * tool already answered (or a late replay) can't move the user.
 */
export async function ackUiNavigate(requestId: string, botId: string, outcome: AckOutcome, path?: string): Promise<boolean> {
  try {
    const response = await fetch(`/api/chat/proxy/v1/ui/navigate/${encodeURIComponent(requestId)}/ack`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bot_id: botId, outcome, path }),
    });
    return response.ok;
  } catch {
    return false;
  }
}
