import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ackUiNavigate, committedForm, decideAutopilot, isUiNavigateEvent, routeOf, runAutopilot, showsChat, showsTaskPopup, taskOf, type AutopilotView } from "./autopilot";
import { isFresh } from "@/lib/botRequest";
import { chatRouteBot } from "@/lib/botRoute";

const view = (over: Partial<AutopilotView> = {}): AutopilotView => ({
  pathname: "/tasks",
  wide: true,
  pinnedBot: "helper",
  autopilotOff: [],
  ...over,
});
const go = (path: string, bot = "helper") => ({ bot_id: bot, path });

describe("routeOf", () => {
  it("keeps in-app routes and drops query and anchor", () => {
    assert.equal(routeOf("/tasks?view=board#x"), "/tasks");
    assert.equal(routeOf("/"), "/");
  });
  it("refuses external, protocol-relative, relative and /api paths", () => {
    for (const path of ["https://example.com/", "//example.com", "/\\example.com", "tasks", "/api/x", "/api"]) {
      assert.equal(routeOf(path), null, path);
    }
  });
  it("refuses dot, empty and encoded-separator segments the router would rewrite", () => {
    for (const path of ["/tasks/../voice", "/tasks/../api/x", "/tasks/%2e%2e/api", "/tasks/./x",
      "/tasks//x", "/tasks%2f..%2fapi", "/tasks%5capi", "/tasks/%E0%A4%A", "/%61pi/x"]) {
      assert.equal(routeOf(path), null, path);
    }
    assert.equal(routeOf("/tasks/TASK-1/"), "/tasks/TASK-1/");
    assert.equal(routeOf("/tasks?next=/../api"), "/tasks");
  });
  it("does not let a dot segment pass as a split page", () => {
    assert.equal(decideAutopilot(go("/tasks/../voice"), view()), "ignore");
  });
});

describe("chatRouteBot", () => {
  it("reads the chat route's bot but not chat history", () => {
    assert.equal(chatRouteBot("/chat/helper"), "helper");
    assert.equal(chatRouteBot("/chat/history"), null);
    assert.equal(chatRouteBot("/tasks"), null);
  });
});

describe("decideAutopilot", () => {
  it("moves the app pane when the bot is pinned beside a page", () => {
    assert.equal(decideAutopilot(go("/repos"), view()), "navigate");
  });
  it("moves from the bot's own chat route (which pins it)", () => {
    assert.equal(decideAutopilot(go("/tasks"), view({ pathname: "/chat/helper", pinnedBot: null })), "navigate");
  });
  it("offers a link on a narrow screen instead of yanking it", () => {
    assert.equal(decideAutopilot(go("/tasks"), view({ pathname: "/chat/helper", pinnedBot: null, wide: false })), "offer");
  });
  it("offers when the user turned autopilot off for that bot", () => {
    assert.equal(decideAutopilot(go("/tasks"), view({ autopilotOff: ["helper"] })), "offer");
  });
  it("offers a page that would replace the chat", () => {
    assert.equal(decideAutopilot(go("/chat/helper"), view()), "offer");
    assert.equal(decideAutopilot(go("/voice"), view()), "offer");
  });
  it("puts another bot's chat beside the asking bot's", () => {
    assert.equal(decideAutopilot(go("/chat/builder"), view()), "navigate");
    assert.equal(decideAutopilot(go("/chat/builder"), view({ pathname: "/chat/helper", pinnedBot: null })), "navigate");
    assert.equal(decideAutopilot(go("/chat/builder"), view({ pathname: "/chat/helper", pinnedBot: "critic" })), "offer");
    assert.equal(decideAutopilot(go("/chat/builder"), view({ pathname: "/chat/helper", pinnedBot: null, wide: false })), "offer");
  });
  it("ignores tabs that don't show that bot's chat", () => {
    assert.equal(decideAutopilot(go("/tasks", "builder"), view()), "ignore");
    assert.equal(decideAutopilot(go("/tasks"), view({ pinnedBot: null })), "ignore");
    assert.equal(decideAutopilot(go("/tasks"), view({ pathname: "/voice" })), "ignore");
  });
  it("ignores a saved extra pane, which may not be mounted", () => {
    assert.equal(showsChat("helper", view({ pinnedBot: "critic", pathname: "/chat/builder" })), false);
    assert.equal(decideAutopilot(go("/tasks"), view({ pinnedBot: "critic", pathname: "/chat/builder" })), "ignore");
  });
  it("never replaces another bot's pin: the open chat's bot only gets the link", () => {
    assert.equal(decideAutopilot(go("/tasks"), view({ pinnedBot: "critic", pathname: "/chat/helper" })), "offer");
  });
  it("ignores an external path", () => {
    assert.equal(decideAutopilot(go("https://example.com/"), view()), "ignore");
  });
});

describe("during a live call (TASK-4510)", () => {
  const phone = view({ wide: false, pinnedBot: null, pathname: "/chat/helper", callHere: "helper" });
  const inCall = (path: string, task?: string) => ({ bot_id: "helper", path, task, on_call: true });

  it("moves the phone running the call to any page or card, from any page", () => {
    for (const pathname of ["/chat/helper", "/avatar/helper", "/tasks", "/voice"]) {
      for (const path of ["/avatar/helper", "/chat/helper", "/tasks?view=board"]) {
        assert.equal(decideAutopilot(inCall(path), { ...phone, pathname }), "navigate", `${pathname} -> ${path}`);
      }
      assert.equal(decideAutopilot(inCall("", "TASK-1"), { ...phone, pathname }), "navigate");
    }
  });
  it("moves it even when the server couldn't tell there is a call", () => {
    assert.equal(decideAutopilot(go("/avatar/helper"), phone), "navigate");
  });
  it("keeps out of other devices, and out of a call with another bot", () => {
    assert.equal(decideAutopilot(inCall("/tasks"), view()), "ignore");
    assert.equal(decideAutopilot(inCall("", "TASK-1"), view()), "ignore");
    assert.equal(decideAutopilot(inCall("/tasks"), { ...phone, callHere: "builder" }), "ignore");
    assert.equal(decideAutopilot(go("/tasks"), { ...phone, callHere: "builder" }), "offer");
  });
  it("keeps the usual rules in the browser beside the window running the call", () => {
    assert.equal(decideAutopilot(inCall("/tasks"), view({ callBeside: "helper" })), "navigate");
    assert.equal(decideAutopilot(inCall("/voice"), view({ callBeside: "helper" })), "offer");
  });
  it("still honours the autopilot switch and refuses external paths", () => {
    assert.equal(decideAutopilot(inCall("/tasks"), { ...phone, autopilotOff: ["helper"] }), "offer");
    assert.equal(decideAutopilot(inCall("https://example.com/"), phone), "ignore");
  });
});

describe("a typed request (TASK-4913)", () => {
  const typed = (path: string, over = {}) => ({ ...go(path), message_id: "m1", ...over });
  const sender = (over: Partial<AutopilotView> = {}) => view({ sentHere: (id) => id === "m1", ...over });
  const other = (over: Partial<AutopilotView> = {}) => view({ sentHere: () => false, ...over });

  it("is only for the window that sent it, whatever the page", () => {
    for (const path of ["/chat/builder", "/tasks"]) {
      assert.equal(decideAutopilot(typed(path), sender()), "navigate");
      assert.equal(decideAutopilot(typed(path), sender({ pathname: "/chat/helper", wide: false })), "offer");
      assert.equal(decideAutopilot(typed(path), other()), "ignore");
    }
    assert.equal(decideAutopilot(typed("", { task: "TASK-1" }), other()), "ignore");
  });
  it("keeps to that window while a call runs in another", () => {
    const event = typed("/tasks", { on_call: true });
    assert.equal(decideAutopilot(event, sender()), "navigate");
    assert.equal(decideAutopilot(event, other({ callHere: "helper" })), "ignore");
  });
});

describe("isFresh", () => {
  it("drops a frame replayed after its lifetime", () => {
    assert.equal(isFresh({ ts: 1000, expires_in: 30 }, 1_020_000), true);
    assert.equal(isFresh({ ts: 1000, expires_in: 30 }, 1_031_000), false);
  });
});

describe("runAutopilot", () => {
  const event = { _type: "ui_navigate" as const, request_id: "r", bot_id: "helper", path: "/repos?x=1", ts: 0, expires_in: 30 };

  /** A tab whose claim response is held until `resolveClaim` is called. */
  function tab(state: AutopilotView, { commits = true } = {}) {
    const acks: string[] = [];
    const pushed: string[] = [];
    /** Full URL (pathname + search + hash), as window.location reports it. */
    let location = state.pathname;
    let resolveClaim: (ok: boolean) => void = () => {};
    let ended: string | undefined;
    const deps = {
      view: () => ({ ...state, pathname: location.split(/[?#]/, 1)[0] }),
      ack: (outcome: string, path?: string) => {
        acks.push(outcome);
        ended = path;
        return outcome === "claimed" ? new Promise<boolean>((r) => { resolveClaim = r; }) : Promise.resolve(true);
      },
      resolvePage: (path: string) => (path.startsWith("/nowhere") ? null : path.replace(/^\/tools\/settings/, "/settings")),
      pin: (bot: string) => { state.pinnedBot = bot; },
      push: (path: string) => { pushed.push(path); if (commits) location = committedForm(path); },
      openTask: (task: string) => {
        pushed.push(`popup:${task}`);
        if (!commits) return;
        const [base, hash = ""] = location.split("#");
        const [pathname, search = ""] = base.split("?");
        const params = new URLSearchParams(search);
        params.set("taskModal", task);
        location = `${pathname}?${params}${hash ? `#${hash}` : ""}`;
      },
      openArtifact: (id: string) => {
        pushed.push(`popup:${id}`);
        if (commits) location += `${location.includes("?") ? "&" : "?"}pgItem=${id}`;
      },
      location: () => location,
    };
    return {
      deps, acks, pushed, state, ended: () => ended,
      navigateManually: (path: string) => { location = path; },
      resolveClaim: (ok: boolean) => resolveClaim(ok),
    };
  }

  it("moves only after the claim is accepted and confirms the observed route", async () => {
    const t = tab(view());
    const run = runAutopilot(event, t.deps);
    await Promise.resolve();
    assert.deepEqual(t.pushed, []);
    t.resolveClaim(true);
    assert.equal(await run, "navigated");
    assert.deepEqual(t.pushed, ["/repos?x=1"]);
    assert.deepEqual(t.acks, ["claimed", "navigated"]);
  });
  it("pins the asking bot's open chat beside the chat it opens", async () => {
    const t = tab(view({ pathname: "/chat/helper", pinnedBot: null }));
    const run = runAutopilot({ ...event, path: "/chat/builder" }, t.deps);
    await new Promise((resolve) => setTimeout(resolve));
    t.resolveClaim(true);
    assert.equal(await run, "navigated");
    assert.equal(t.state.pinnedBot, "helper");
    assert.deepEqual(t.pushed, ["/chat/builder"]);
  });
  it("does nothing when the claim is refused (the tool already answered)", async () => {
    const t = tab(view());
    const run = runAutopilot(event, t.deps);
    await Promise.resolve();
    t.resolveClaim(false);
    assert.equal(await run, "refused");
    assert.deepEqual(t.pushed, []);
    assert.deepEqual(t.acks, ["claimed"]);
  });
  it("releases when the user navigated while the claim was pending", async () => {
    const t = tab(view());
    const run = runAutopilot(event, t.deps);
    await Promise.resolve();
    t.navigateManually("/settings");
    t.resolveClaim(true);
    assert.equal(await run, "released");
    assert.deepEqual(t.pushed, []);
    assert.deepEqual(t.acks, ["claimed", "released"]);
  });
  it("releases when autopilot was turned off while the claim was pending", async () => {
    const t = tab(view());
    const run = runAutopilot(event, t.deps);
    await Promise.resolve();
    t.state.autopilotOff = ["helper"];
    t.resolveClaim(true);
    assert.equal(await run, "released");
    assert.deepEqual(t.pushed, []);
  });
  it("releases when the bot was unpinned or another bot pinned meanwhile", async () => {
    for (const pinned of [null, "critic"]) {
      const t = tab(view());
      const run = runAutopilot(event, t.deps);
      await Promise.resolve();
      t.state.pinnedBot = pinned;
      t.resolveClaim(true);
      assert.equal(await run, "released", String(pinned));
      assert.deepEqual(t.pushed, []);
      assert.equal(t.state.pinnedBot, pinned);
    }
  });
  it("releases when the window narrowed meanwhile", async () => {
    const t = tab(view());
    const run = runAutopilot(event, t.deps);
    await Promise.resolve();
    t.state.wide = false;
    t.resolveClaim(true);
    assert.equal(await run, "released");
  });
  it("releases, not navigated, when the router didn't commit the route", async () => {
    const t = tab(view(), { commits: false });
    const run = runAutopilot(event, t.deps);
    await Promise.resolve();
    t.resolveClaim(true);
    assert.equal(await run, "released");
    assert.deepEqual(t.acks, ["claimed", "released"]);
  });
  it("pins the open chat's bot only when nothing is pinned", async () => {
    const t = tab(view({ pathname: "/chat/helper", pinnedBot: null }));
    const run = runAutopilot(event, t.deps);
    await Promise.resolve();
    t.resolveClaim(true);
    assert.equal(await run, "navigated");
    assert.equal(t.state.pinnedBot, "helper");
  });
  it("does not undo an explicit unpin on the bot's own chat route", async () => {
    const t = tab(view({ pathname: "/chat/helper?message=first", pinnedBot: "helper" }));
    const run = runAutopilot(event, t.deps);
    await Promise.resolve();
    t.state.pinnedBot = null; // the user clicks Unpin while the claim is pending
    t.resolveClaim(true);
    assert.equal(await run, "released");
    assert.deepEqual(t.pushed, []);
    assert.equal(t.state.pinnedBot, null);
  });
  it("releases on a same-path change of search or hash", async () => {
    for (const next of ["/chat/helper?message=chosen", "/chat/helper?message=first#m2"]) {
      const t = tab(view({ pathname: "/chat/helper?message=first", pinnedBot: "helper" }));
      const run = runAutopilot(event, t.deps);
      await Promise.resolve();
      t.navigateManually(next);
      t.resolveClaim(true);
      assert.equal(await run, "released", next);
      assert.deepEqual(t.pushed, []);
    }
  });
  it("reports the page the tab ended on, not the one asked for (TASK-4663)", async () => {
    const t = tab(view());
    const deps = { ...t.deps, push: () => { t.navigateManually("/repos"); } }; // query dropped
    const run = runAutopilot(event, deps);
    await Promise.resolve();
    t.resolveClaim(true);
    assert.equal(await run, "navigated");
    assert.equal(t.ended(), "/repos");
  });
  it("opens and reports the page a moved address leads to (TASK-4663)", async () => {
    const t = tab(view());
    const run = runAutopilot({ ...event, path: "/tools/settings/phone-app" }, t.deps);
    await Promise.resolve();
    t.resolveClaim(true);
    assert.equal(await run, "navigated");
    assert.deepEqual(t.pushed, ["/settings/phone-app"]);
    assert.equal(t.ended(), "/settings/phone-app");
  });
  it("confirms a destination the browser percent-encodes", async () => {
    const t = tab(view());
    const run = runAutopilot({ ...event, path: "/tasks?q=a b#x" }, t.deps);
    await Promise.resolve();
    t.resolveClaim(true);
    assert.equal(await run, "navigated");
  });
  it("moves a phone in a call without pinning anything (TASK-4510)", async () => {
    const t = tab(view({ wide: false, pathname: "/chat/helper", pinnedBot: null, callHere: "helper" }));
    const run = runAutopilot({ ...event, path: "/avatar/helper" }, t.deps);
    await Promise.resolve();
    t.resolveClaim(true);
    assert.equal(await run, "navigated");
    assert.deepEqual(t.acks, ["claimed", "navigated"]);
    assert.equal(t.state.pinnedBot, null);
  });
  it("releases when the call ended while the claim was pending", async () => {
    const t = tab(view({ wide: false, pathname: "/chat/helper", pinnedBot: null, callHere: "helper" }));
    const run = runAutopilot(event, t.deps);
    await Promise.resolve();
    t.state.callHere = null;
    t.resolveClaim(true);
    assert.equal(await run, "released");
    assert.deepEqual(t.pushed, []);
  });
  it("says so and stays put when the app has no such page", async () => {
    const t = tab(view());
    assert.equal(await runAutopilot({ ...event, path: "/nowhere" }, t.deps), "no_page");
    assert.deepEqual(t.acks, ["no_page"]);
    assert.deepEqual(t.pushed, []);
  });
  it("offers without claiming when it can't move", async () => {
    const t = tab(view({ wide: false, pathname: "/chat/helper", pinnedBot: null }));
    assert.equal(await runAutopilot(event, t.deps), "offered");
    assert.deepEqual(t.acks, ["offered"]);
  });
  describe("task popup in place (TASK-3705)", () => {
    const card = { _type: "ui_navigate" as const, request_id: "r", bot_id: "helper", path: "", task: "task-12", ts: 0, expires_in: 30 };

    it("opens over any page showing the chat, pinned to another bot or not, and keeps the query", async () => {
      const t = tab(view({ pathname: "/chat/helper", pinnedBot: "loopy" }));
      t.navigateManually("/chat/helper?x=1");
      const run = runAutopilot(card, t.deps);
      t.resolveClaim(true);
      assert.equal(await run, "navigated");
      assert.deepEqual(t.pushed, ["popup:TASK-12"]);
      assert.equal(t.deps.location(), "/chat/helper?x=1&taskModal=TASK-12");
      assert.equal(t.state.pinnedBot, "loopy");
      assert.deepEqual(t.acks, ["claimed", "navigated"]);
    });
    it("offers the link on a narrow tab and ignores tabs without the chat", () => {
      assert.equal(decideAutopilot(card, view({ wide: false, pathname: "/chat/helper" })), "offer");
      assert.equal(decideAutopilot(card, view({ pinnedBot: null, pathname: "/voice" })), "ignore");
    });
    it("releases when the popup never reaches the URL", async () => {
      const t = tab(view(), { commits: false });
      const run = runAutopilot(card, t.deps);
      t.resolveClaim(true);
      assert.equal(await run, "released");
      assert.deepEqual(t.acks, ["claimed", "released"]);
    });
    it("opens a Playground item's path as a popup too, keeping the page and the pin", async () => {
      const id = "pg_01JABCDEFGHJKMNPQRSTVWXYZ0";
      const item = { ...card, task: undefined, path: `/media/playground?open=${id}` };
      const t = tab(view({ pathname: "/chat/helper", pinnedBot: "loopy" }));
      const run = runAutopilot(item, t.deps);
      await Promise.resolve();
      t.resolveClaim(true);
      assert.equal(await run, "navigated");
      assert.deepEqual(t.pushed, [`popup:${id}`]);
      assert.equal(t.deps.location(), `/chat/helper?pgItem=${id}`);
      assert.equal(t.state.pinnedBot, "loopy");
      assert.equal(decideAutopilot(item, view({ wide: false, pathname: "/chat/helper" })), "offer");
    });
    it("accepts a cuid rewritten to its TASK-N", () => {
      assert.equal(showsTaskPopup("?taskModal=TASK-9", "ckabcdefghijklmnopqrstu"), true);
      assert.equal(showsTaskPopup("?taskModal=TASK-9", "TASK-8"), false);
      assert.equal(taskOf({ task: "not a ref" }), null);
    });
  });
});

describe("ackUiNavigate", () => {
  it("is true only when the server accepts the claim", async () => {
    const original = globalThis.fetch;
    try {
      globalThis.fetch = (async () => new Response("{}", { status: 200 })) as typeof fetch;
      assert.equal(await ackUiNavigate("a".repeat(32), "helper", "navigated"), true);
      // The tool already answered (closed request): the tab must not move.
      globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
      assert.equal(await ackUiNavigate("a".repeat(32), "helper", "navigated"), false);
      globalThis.fetch = (async () => { throw new TypeError("offline"); }) as typeof fetch;
      assert.equal(await ackUiNavigate("a".repeat(32), "helper", "navigated"), false);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("isUiNavigateEvent", () => {
  it("requires the request id, bot and path", () => {
    assert.equal(isUiNavigateEvent({ _type: "ui_navigate", request_id: "a", bot_id: "helper", path: "/" }), true);
    assert.equal(isUiNavigateEvent({ _type: "ui_navigate", bot_id: "helper", path: "/" }), false);
    assert.equal(isUiNavigateEvent(null), false);
  });
});
