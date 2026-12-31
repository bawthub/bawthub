/**
 * TASK-4056: a chat on screen is never rebuilt while it stays on screen,
 * whatever happens around it: panes added, closed, pinned, turned or navigated.
 * Unmounting it closed its speech socket mid-reply. Mounts the real layouts and
 * routes; only the chat itself is a stand-in.
 */
import assert from "node:assert/strict";
import test, { before, beforeEach, mock } from "node:test";
import React, { act, useEffect, useRef } from "react";
import { Window } from "happy-dom";
import { MemoryRouter, Outlet, Route, Routes, useLocation, useNavigate } from "react-router-dom";

const win = new Window({ url: "http://localhost/", width: 1440, height: 900 });
for (const [key, value] of Object.entries({
  window: win, document: win.document, navigator: win.navigator, localStorage: win.localStorage,
  ResizeObserver: win.ResizeObserver, HTMLElement: win.HTMLElement, Node: win.Node, IS_REACT_ACT_ENVIRONMENT: true,
  requestAnimationFrame: (): number => 0, cancelAnimationFrame: () => {},
})) Object.defineProperty(globalThis, key, { configurable: true, value });

const log: string[] = [];
function FakeChat({ botId }: { botId?: string }) {
  const route = useActiveBot();
  const bot = botId ?? route ?? "";
  const first = useRef(bot);
  useEffect(() => {
    const opened = first.current;
    log.push(`mount ${opened}`);
    return () => { log.push(`unmount ${opened}`); };
  }, []);
  return <textarea aria-label={bot} defaultValue="" />;
}
const bots = ["pinned", "scout", "nova", "extra"].map((slug) => ({ slug, name: slug }));
mock.module("./ChatUI", { defaultExport: FakeChat });
mock.module("./voice/ChatVoiceEngine", { defaultExport: ({ selectedBot }: { selectedBot: string }) => <i data-voice={selectedBot} /> });
mock.module("@/lib/useBots", { namedExports: { useBots: () => ({ bots }) } });
mock.module("@/app/useLastBot", { namedExports: { useLastBot: () => "scout" } });

let useActiveBot: typeof import("@/app/useSelectedBot").useActiveBot;
let Workspace: typeof import("./WorkspaceSplitLayout").default, ChatLayout: typeof import("../(app)/(fullscreen)/chat/layout").default;
let splitView: typeof import("./useSplitView").useSplitView, createRoot: typeof import("react-dom/client").createRoot;
before(async () => {
  ({ useActiveBot } = await import("@/app/useSelectedBot"));
  await (await import("./LazyChatUI")).default.load();
  ({ default: Workspace } = await import("./WorkspaceSplitLayout"));
  ({ default: ChatLayout } = await import("../(app)/(fullscreen)/chat/layout"));
  ({ useSplitView: splitView } = await import("./useSplitView"));
  ({ createRoot } = await import("react-dom/client"));
});
beforeEach(() => { log.length = 0; });

type Split = Partial<Pick<ReturnType<typeof splitView.getState>, "pinnedBot" | "extraPanes" | "orientation">>;
/** An address to visit, or a change to the split. */
type Stop = string | Split;

/**
 * Starts at `path`, then makes each stop; `keep`'s chat must stay the same one
 * throughout. Returns the other chats on screen after each stop.
 */
async function tour(path: string, stops: Stop[], width: number, start: Split = {}, keep = "pinned") {
  win.happyDOM.setViewport({ width, height: 900 });
  splitView.setState({ pinnedBot: "pinned", extraPanes: [], orientation: "columns", ...start });
  let go: (to: string) => void = () => {};
  function Shell() {
    const navigate = useNavigate();
    useEffect(() => { go = (to) => void navigate(to); }, [navigate]);
    return <Workspace pathname={useLocation().pathname}><Outlet /></Workspace>;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => root.render(
    <MemoryRouter initialEntries={[path]}><Routes><Route element={<Shell />}>
      <Route path="/ops/turn-logs" element={<p>turn log</p>} />
      <Route path="/tasks" element={<p>tasks</p>} />
      <Route path="/avatar" element={<p>avatar</p>} />
      <Route path="/start" element={<p>start</p>} />
      <Route path="/chat" element={<ChatLayout><Outlet /></ChatLayout>}>
        <Route path=":bot" element={null} /><Route path=":bot/threads" element={<p>conversations</p>} />
      </Route>
    </Route></Routes></MemoryRouter>,
  ));
  const pane = () => host.querySelector<HTMLTextAreaElement>(`textarea[aria-label="${keep}"]`);
  const first = pane();
  assert.ok(first, `${path}: ${keep}'s chat is on screen`);
  first.value = "half a draft";
  const others: string[][] = [];
  for (const stop of stops) {
    await act(async () => { if (typeof stop === "string") go(stop); else splitView.setState(stop); });
    assert.ok(pane() === first, `${JSON.stringify(stop)}: same chat`);
    assert.equal(pane()!.value, "half a draft");
    others.push([...host.querySelectorAll("textarea")].map((el) => el.getAttribute("aria-label")!).filter((bot) => bot !== keep));
  }
  assert.deepEqual(log.filter((line) => line.endsWith(` ${keep}`)), [`mount ${keep}`]);
  await act(async () => root.unmount());
  host.remove();
  return others;
}

for (const width of [1440, 1000]) {
  test(`${width}px: turn log, chat, another chat, dashboard, avatar and its own chat keep the pinned pane`, async () => {
    const others = await tour("/ops/turn-logs", ["/chat/scout", "/chat/nova", "/tasks", "/chat/scout", "/chat/pinned", "/chat/nova", "/avatar", "/start", "/ops/turn-logs"], width);
    assert.deepEqual(others, [["scout"], ["nova"], [], ["scout"], [], ["nova"], [], [], []], "exactly one chat per pane");
  });
}

test("stacked rows and extra panes keep it too", async () => {
  assert.deepEqual(await tour("/chat/scout", ["/ops/turn-logs", "/chat/nova"], 1440, { orientation: "rows" }), [[], ["nova"]]);
  log.length = 0;
  assert.deepEqual(await tour("/ops/turn-logs", ["/chat/scout", "/chat/pinned", "/tasks"], 1440, { extraPanes: ["extra"] }), [["scout", "extra"], ["extra"], []]);
});

test("narrow stacked chats keep it between chats", async () => {
  await tour("/chat/scout", ["/chat/nova", "/chat/pinned", "/chat/scout"], 700, { orientation: "rows" });
});

// 1440 and 784 (the narrowest side by side) as columns; a phone stacks.
for (const [width, orientation] of [[1440, "columns"], [784, "columns"], [390, "rows"]] as const) {
  test(`${width}px ${orientation}: a chat keeps going as panes are added, closed, pinned and unpinned`, async () => {
    const third = width > 784 ? ["nova", "extra"] : ["nova"];
    const others = await tour("/chat/scout", [
      { extraPanes: ["nova"] }, { extraPanes: ["nova", "extra"] }, { extraPanes: ["nova"] }, { extraPanes: [] },
      { pinnedBot: "scout" }, { extraPanes: ["nova"] }, { pinnedBot: null }, { extraPanes: [] },
    ], width, { pinnedBot: null, orientation }, "scout");
    const stacked = orientation === "rows" ? ["nova", "extra"] : third;
    assert.deepEqual(others, [["nova"], stacked, ["nova"], [], [], ["nova"], ["nova"], []]);
  });
}

test("turning columns into rows, pinning the other chat and swapping the main one keep every chat", async () => {
  for (const keep of ["scout", "nova"]) {
    log.length = 0;
    await tour("/chat/scout", [
      { orientation: "rows" }, { orientation: "columns" }, { pinnedBot: "nova", extraPanes: [] }, { pinnedBot: null, extraPanes: ["nova"] },
      { extraPanes: ["scout", "nova"] }, "/chat/nova",
    ], 1440, { pinnedBot: null, extraPanes: ["nova"] }, keep);
  }
});

test("pinning the open chat carries it to a dashboard page", async () => {
  assert.deepEqual(await tour("/chat/scout", [{ pinnedBot: "scout" }, "/ops/turn-logs", "/chat/scout"], 1440, { pinnedBot: null }, "scout"), [[], [], []]);
});

test("a chat stays up behind its own conversation list", async () => {
  await tour("/chat/scout", ["/chat/scout/threads", "/chat/scout"], 1440, { pinnedBot: null }, "scout");
});

test("switching the open chat reuses its pane, alone or beside others", async () => {
  await tour("/chat/scout", ["/chat/extra"], 1440, { extraPanes: ["nova"] });
  assert.deepEqual(log.filter((line) => line.startsWith("mount")).sort(), ["mount nova", "mount pinned", "mount scout"]);
});

test("the start page has its coordinator's chat beside it, unless a bot is pinned", async () => {
  const { useStartPane } = await import("../start/startPane");
  win.happyDOM.setViewport({ width: 1440, height: 900 });
  const host = document.createElement("div");
  const root = createRoot(host);
  const chats = () => [...host.querySelectorAll("textarea")].map((el) => el.getAttribute("aria-label"));
  const show = (path: string) => act(async () => root.render(<MemoryRouter><Workspace pathname={path}><p>page</p></Workspace></MemoryRouter>));
  splitView.setState({ pinnedBot: null, extraPanes: [], orientation: "columns" });
  useStartPane.setState({ bot: "nova" });
  try {
    await show("/start");
    assert.deepEqual(chats(), ["nova"]);
    assert.ok(host.querySelector('[aria-label="nova chat"]'), "it isn't a pin");
    await act(async () => splitView.setState({ pinnedBot: "pinned" }));
    assert.deepEqual(chats(), ["pinned"]);
    await act(async () => splitView.setState({ pinnedBot: null }));
    await show("/tasks");
    assert.deepEqual(chats(), [], "only the start page brings its own chat");
  } finally {
    await act(async () => root.unmount());
    useStartPane.setState({ bot: null });
  }
});

test("TASK-4909: the start page's bot is heard where its chat has no pane", async () => {
  const { useStartPane } = await import("../start/startPane");
  const host = document.createElement("div");
  const root = createRoot(host);
  const voices = () => [...host.querySelectorAll("[data-voice]")].map((el) => el.getAttribute("data-voice"));
  const show = async (path: string, width: number) => {
    win.happyDOM.setViewport({ width, height: 900 });
    await act(async () => root.render(<MemoryRouter key={width}><Workspace pathname={path}><p>page</p></Workspace></MemoryRouter>));
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
  };
  splitView.setState({ pinnedBot: null, extraPanes: [], orientation: "columns" });
  useStartPane.setState({ bot: "nova" });
  try {
    await show("/start", 390);
    assert.deepEqual(voices(), ["nova"]);
    await show("/tasks", 390);
    assert.deepEqual(voices(), [], "only on the start page");
    await show("/start", 1440);
    assert.deepEqual(voices(), [], "the chat beside it speaks for itself");
  } finally {
    await act(async () => root.unmount());
    useStartPane.setState({ bot: null });
  }
});

test("a page link in the pinned chat opens in the page beside it; every other press is the link's own", async () => {
  win.happyDOM.setViewport({ width: 1440, height: 900 });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let at = "";
  function Shell() {
    const { pathname, search, hash } = useLocation();
    useEffect(() => { at = pathname + search + hash; });
    return <Workspace pathname={pathname}><p>page</p></Workspace>;
  }
  const show = (path: string) => act(async () => root.render(<MemoryRouter key={path} initialEntries={[path]}><Shell /></MemoryRouter>));
  /** Presses a reply's link in `bot`'s chat; true when the app took it. */
  const press = async (bot: string, href: string, init: MouseEventInit = {}) => {
    const link = Object.assign(document.createElement("a"), { className: "md-link", target: "_blank" });
    link.setAttribute("href", href);
    host.querySelector(`textarea[aria-label="${bot}"]`)!.after(link);
    const click = new win.MouseEvent("click", { bubbles: true, cancelable: true, button: 0, ...init as object });
    await act(async () => { link.dispatchEvent(click as unknown as Event); });
    link.remove();
    return click.defaultPrevented;
  };
  try {
    splitView.setState({ pinnedBot: "pinned", extraPanes: [], orientation: "columns" });
    await show("/tasks");
    for (const init of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) assert.equal(await press("pinned", "/ops/turn-logs", init), false);
    for (const href of ["https://example.com/tasks", "/api/chat/uploads/ma_1", "/v1/uploads/ma_1", "/icons/app.png", "/site-preview/", "/health", "/login", "#part", "mailto:a@example.com"]) {
      assert.equal(await press("pinned", href), false, href);
    }
    assert.equal(at, "/tasks");
    assert.equal(await press("pinned", "/ops/turn-logs?bot=nova#last"), true);
    assert.equal(at, "/ops/turn-logs?bot=nova#last");

    await show("/chat/scout");
    assert.equal(await press("pinned", "/tasks"), false, "another chat beside it, not a page");
    assert.equal(await press("scout", "/tasks"), false, "a chat that isn't pinned");
    await act(async () => splitView.setState({ pinnedBot: null }));
    assert.equal(await press("scout", "/tasks"), false, "a chat on its own");
    assert.equal(at, "/chat/scout");
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
