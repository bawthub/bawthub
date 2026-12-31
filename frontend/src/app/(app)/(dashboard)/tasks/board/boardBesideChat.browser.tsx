// TASK-4940: beside a pinned chat the task board lays itself out by its pane,
// not the window. A narrow pane gets the tabs and the column holding the work;
// a wide pane, or no chat, gets the columns side by side.
// Run: node scripts/browser-checks/run.mjs board-beside-chat
import { useSplitView } from "@/app/chat/useSplitView";

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const until = async (what: () => unknown) => { for (let i = 0; i < 100 && !what(); i++) await wait(50); };

const at = new Date().toISOString();
export const task = (n: number, status: string, title: string, more: object = {}) => ({
  id: `task-${n}`, shortId: `TASK-${n}`, title, status, description: "What to change and how to check it.", response: null, priority: "MEDIUM",
  modelId: null, planned: false, projectId: null, project: null, agentBotId: n % 2 ? "alpha" : "beta", createdAt: at, updatedAt: at, statusSince: at,
  position: n, labels: [], focusRank: null, focusedAt: null, archivedAt: null, blockedReason: null,
  stepsTotal: 0, stepsDone: 0, dependsOnIds: [], dependedOnByCount: 0, activitiesCount: 0, uploadsCount: 0, imageCount: 0, ...more,
});
/** Nothing needs the operator or a review: the two first columns are empty. */
const TASKS = [
  task(1, "IN_PROGRESS", "Let the weekly report be sent to more than one address"),
  task(2, "IN_PROGRESS", "Search finds a note by the words inside its attachments"),
  task(3, "QUEUED", "Remember the last folder used when saving", { focusRank: 1, focusedAt: at }),
  task(4, "QUEUED", "Show the backup's age on the home page"),
  task(5, "QUEUED", "A shorter welcome message for new people"),
  task(6, "COMPLETED", "Pictures load faster on a slow connection"),
];

/** The board on these tasks, with these agents if given; returns the undo. */
export function serveBoard(tasks: object[], bots?: string[]) {
  const realFetch = window.fetch;
  window.fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input), location.href).pathname;
    if (path === "/api/tasks/grid") return Response.json({ tasks, total: tasks.length, at: Date.now() });
    if (path === "/api/tasks/fleet") return Response.json({ executing: [], stale: [], windowHours: 24 });
    if (bots && path === "/api/chat/bots") {
      const { data } = await (await realFetch(input, init)).json() as { data: object[] };
      return Response.json({ data: [...data, ...bots.map((name) => ({ ...data[0], id: name.toLowerCase(), slug: name.toLowerCase(), name, bot_type: "agent" }))] });
    }
    return realFetch(input, init);
  };
  const reread = () => bots && window.dispatchEvent(new CustomEvent("app:bots-updated"));
  reread();
  return () => { window.fetch = realFetch; reread(); };
}

export async function verifyBoardBesideChat() {
  const shot = (window as unknown as { __shot: (label: string) => Promise<void> }).__shot;
  const checks: Record<string, boolean> = {};
  const restore = serveBoard(TASKS);
  const phone = window.innerWidth < 768;
  const lane = (id: string) => document.querySelector<HTMLElement>(`[data-lane="${id}"]`);
  const tabs = () => !!document.querySelector("[data-board-pager]")?.getClientRects().length;
  /** The lanes wholly on screen in the board's strip. */
  const shown = () => {
    const strip = lane("doing")!.parentElement!.getBoundingClientRect();
    return [...document.querySelectorAll<HTMLElement>("[data-lane]")].filter((el) => {
      const box = el.getBoundingClientRect();
      return box.left >= strip.left - 1 && box.right <= strip.right + 1;
    }).map((el) => el.dataset.lane).join();
  };
  try {
    useSplitView.getState().setPinnedBot(null);
    window.history.pushState({}, "", "/tasks/board");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await until(() => lane("doing"));
    await wait(600);
    checks["no chat beside it: tabs only on a phone"] = tabs() === phone;
    if (phone) checks["phone opens on the work"] = shown() === "doing";
    await shot("alone");
    if (phone) return { ok: Object.values(checks).every(Boolean), checks };

    useSplitView.getState().setPinnedBot("alpha");
    await until(() => document.querySelector(".workspace-route-pane"));
    await wait(1000);
    checks["narrow pane: tabs"] = tabs();
    checks[`narrow pane shows the work, one full column (${shown()})`] = shown() === "doing";
    await shot("narrow-pane");
    document.querySelector<HTMLElement>("#board-lanes-tab-todo")!.click();
    await wait(1000);
    checks[`a tab opens its column (${shown()})`] = shown() === "todo";
    await shot("narrow-pane-todo");

    document.querySelector("[role='separator'][aria-label^='Resize pinned chat']")!
      .dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    await wait(1000);
    checks["wide pane: side by side"] = !tabs() && shown().split(",").length > 1;
    await shot("wide-pane");
  } finally {
    restore();
    useSplitView.getState().setPinnedBot(null);
  }
  return { ok: Object.values(checks).every(Boolean), checks };
}
