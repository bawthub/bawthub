/**
 * TASK-5072: tells the app which private conversations this page is in.
 *
 * The app ends one when no page is left in it. Only the app can do that once a
 * tab is closed, and it gives a closing page time to come back from a reload.
 */
import { onAppResync } from "@/lib/appResync";
import { backgroundRequest } from "@/lib/backgroundRequest";
import { nextSeq, PAGE, tabsInPrivateThread } from "./privateTab";
import { forgetThread, sessionScopeQuery } from "./useThreadStore";

interface Scope { botId: string; userId: string | null; retry?: ReturnType<typeof setTimeout> }
interface Heard { ended?: boolean; open?: boolean }
type State = "open" | "left" | "closing" | "look";
const here = new Map<string, Scope>();
let listening = false;
/** Between closing and coming back from the page cache, when it must not say it is in. */
let closing = false;
const RETRY_MS = 1000, RETRY_MAX_MS = 10_000;

const say = (threadId: string, { botId, userId }: Scope, state: State, others?: Record<string, number>): Promise<Response> => fetch(
  `/api/chat/sessions/${encodeURIComponent(threadId)}/presence?${sessionScopeQuery(botId, userId)}`,
  backgroundRequest({
    method: "POST", keepalive: true, // so it still arrives when the page goes right after
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ page: PAGE, seq: nextSeq(), state, others }),
  }),
);

/** Says this page is in it until the app has heard: one it doesn't know of could lose the conversation. */
async function sayOpen(threadId: string, scope: Scope, retryMs = RETRY_MS): Promise<void> {
  clearTimeout(scope.retry);
  const res = await say(threadId, scope, "open").catch(() => null);
  if (res && res.status < 500) return; // heard, or it is over
  if (closing || here.get(threadId) !== scope) return;
  clearTimeout(scope.retry);
  scope.retry = setTimeout(() => {
    if (here.get(threadId) === scope) void sayOpen(threadId, scope, Math.min(retryMs * 2, RETRY_MAX_MS));
  }, retryMs);
}

/** This page shows the conversation. Repeating it changes nothing. */
export function joinPrivateThread(threadId: string, botId: string, userId: string | null): void {
  const was = here.get(threadId);
  if (was?.botId === botId && was.userId === userId) return;
  const scope: Scope = { botId, userId };
  here.set(threadId, scope);
  void sayOpen(threadId, scope);
  if (listening) return;
  listening = true;
  window.addEventListener("pagehide", () => {
    closing = true;
    for (const [id, at] of here) {
      clearTimeout(at.retry);
      void say(id, at, "closing").catch(() => {}); // the idle limit still ends it
    }
  });
  // Back from the browser's page cache, or the app restarted.
  onAppResync(() => { closing = false; for (const [id, at] of here) void sayOpen(id, at); });
}

/** This page left it. The last page out ends it. */
export async function quitPrivateThread(threadId: string): Promise<void> {
  // Asked first: until this page has said it left, closing it still says so.
  const others = await tabsInPrivateThread(threadId);
  const scope = here.get(threadId);
  if (!scope) return;
  here.delete(threadId);
  clearTimeout(scope.retry);
  try {
    const res = await say(threadId, scope, "left", others);
    if (res.ok && ((await res.json()) as Heard).ended) forgetThread(scope.botId, scope.userId, threadId);
  } catch { /* the app's idle limit still ends it */ }
}

/** Whether any page has it open. Looking at one nobody has open starts its last wait. */
export async function lookAtPrivateThread(threadId: string, botId: string, userId: string | null): Promise<boolean> {
  const res = await say(threadId, { botId, userId }, "look");
  if (res.status === 404 || res.status === 410) return false;
  if (!res.ok) throw new Error(`Private conversation look failed (${res.status})`);
  return ((await res.json()) as Heard).open === true;
}
