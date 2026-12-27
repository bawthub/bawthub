import { errorBody, formatApiError } from "@/lib/apiClient";
import { wordsForFailure } from "@/lib/requestError";

/**
 * Whether a Settings page or window says a server failure itself (TASK-4358).
 *
 * Pages under ToolsLayout (Bots, Ops, Settings, Voices) show a failed load or
 * save where it happened, with the server's own reason. The fetch notifier asks
 * here before raising "Server error" for the same thing. It looks for that
 * reason, or the page's own words for it (`failureInWords`), on screen rather
 * than trusting the request, so a failure nothing reports still reaches its toast.
 *
 * Only text that appeared after the failure counts, or text this same request
 * put there earlier (Retry failing again leaves the message untouched). An older
 * message from another request with the same reason doesn't.
 */

const PAGE = ".tools-surface";
const REPORTS = `${PAGE}, [role="dialog"], [role="alertdialog"]`;
const CHAT = '[data-workspace-pane="chat"], [data-chat-pane]';
/**
 * Requests chat, approvals and calls make, which can run beside a Settings page:
 * their toast comes at once, as it always did. Everything under /api/chat is
 * chat's except the few parts Settings uses. A Settings page that reads one of
 * chat's own (Messages reads its history) marks it `failureShownByCaller`.
 */
const LEFT_ALONE = [
  /^\/api\/chat(?!\/(proxy|auth|bots|ops|profile-summary)(\/|$))/,
  /^\/api\/chat\/proxy\/v1\/(chat|inter-bot-deliveries|recall|turn-changed-files|ui|ws)(\/|$)/,
  /^\/api\/media\/response-audio(\/|$)/,
  /^\/v1\/tts\/chat(\/|$)/,
];
/**
 * How long the page gets. A failed read is tried twice more first (main.tsx),
 * at most 2 s apart, and each try starts the wait again.
 */
const READ_WAIT_MS = 5_000;
const SAVE_WAIT_MS = 1_000;

type Reply = { status: number; text: string | null; response: Response };

export type PageWatch = {
  /** Resolves true once the page shows it, false when it didn't in time, null when a later answer replaced it. */
  shows(reply: Reply): Promise<boolean | null>;
  /** Stop looking, when the failure is reported some other way. */
  stop(): void;
};

const waiting = new Map<string, () => void>();
/** The text that last reported each request. */
const reportedIn = new Map<string, WeakRef<Text>>();

const clean = (text: string) => text.replace(/\s+/g, " ").trim();
const requestKey = (method: string, url: string) => `${method} ${url}`;

/** Whether a piece of text on the page gives this failure's reason, or its status when the server gave none. */
function reasonMatcher({ status, text, response }: Reply): (onPage: string) => boolean {
  const body = errorBody(text ?? "");
  const reasons = [formatApiError(body, status, ""), body.detail, body.error, body.message]
    .filter((reason): reason is string => typeof reason === "string")
    .map(clean)
    .filter((reason) => reason && reason !== `(${status})`);
  const bare = new RegExp(`\\(${status}\\)|\\b(HTTP|status) ${status}\\b`, "i");
  return (onPage) => {
    const words = clean(wordsForFailure(response) ?? ""); // Set only once the page has read the reply.
    if (words && clean(onPage).includes(words)) return true;
    return reasons.length ? reasons.some((reason) => clean(onPage).includes(reason)) : bare.test(onPage);
  };
}

function onScreen(text: Text): boolean {
  const parent = text.parentElement;
  if (!parent?.isConnected || !parent.closest(REPORTS) || parent.closest(CHAT)) return false;
  return parent.checkVisibility?.({ visibilityProperty: true }) ?? true;
}

function textsIn(node: Node): Text[] {
  if (node.nodeType === 3) return [node as Text];
  return [...node.childNodes].flatMap(textsIn);
}

/** A read that went through after all: its earlier failure is over. */
export function noteReadAnswered(method: string, url: string): void {
  if (method === "GET") waiting.get(requestKey(method, url))?.();
}

/**
 * Start looking, before the caller has the response and can render it.
 * Null when this failure is not a Settings page's to report.
 */
export function watchPageForFailure(method: string, url: string, path: string): PageWatch | null {
  if (typeof document === "undefined" || typeof window.MutationObserver !== "function") return null;
  if (LEFT_ALONE.some((chats) => chats.test(path)) || window.location.pathname.startsWith("/ops/approvals") || !document.querySelector(PAGE)) return null;

  const key = requestKey(method, url);
  waiting.get(key)?.();

  const fresh = new Set<Text>();
  let matches: ((onPage: string) => boolean) | null = null;
  let settle!: (shown: boolean | null) => void;
  const result = new Promise<boolean | null>((resolve) => { settle = resolve; });
  let timer: ReturnType<typeof setTimeout> | undefined;

  const collect = (records: MutationRecord[]) => {
    for (const record of records) {
      if (record.type === "characterData") fresh.add(record.target as Text);
      else for (const node of record.addedNodes) for (const text of textsIn(node)) fresh.add(text);
    }
  };
  const look = () => {
    if (!matches) return;
    const earlier = reportedIn.get(key)?.deref();
    const found = [...(earlier ? [earlier] : []), ...fresh].find((text) => matches!(text.data) && onScreen(text));
    if (!found) return;
    reportedIn.set(key, new WeakRef(found));
    finish(true);
  };
  const observer = new window.MutationObserver((records) => { collect(records); look(); });
  const finish = (shown: boolean | null) => {
    observer.disconnect();
    clearTimeout(timer);
    if (waiting.get(key) === replaced) waiting.delete(key);
    settle(shown);
  };
  const replaced = () => finish(null);
  waiting.set(key, replaced);
  observer.observe(document.body, { childList: true, characterData: true, subtree: true });

  return {
    shows(reply) {
      matches = reasonMatcher(reply);
      collect(observer.takeRecords());
      timer = setTimeout(() => finish(false), method === "GET" ? READ_WAIT_MS : SAVE_WAIT_MS);
      look();
      return result;
    },
    stop: () => finish(null),
  };
}
