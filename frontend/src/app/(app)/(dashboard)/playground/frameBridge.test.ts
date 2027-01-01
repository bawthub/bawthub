import assert from "node:assert/strict";
import { test } from "node:test";
import { Window } from "happy-dom";
import { SCREEN_SCRIPT } from "@/app/mockupTags/innerScroll";
import { BARS_MESSAGE, LINK_MESSAGE, REACH_MESSAGE, SCROLL_MESSAGE, withFormsKeptInPage, withScrollBridge, type FrameScroll } from "./api";

type Message = { type: string; href?: string; what?: string; picked?: string[] };

/** The steps a browser keeps for a page. */
class History {
  steps: unknown[] = [null];
  at = 0;
  constructor(private landed: (state: unknown) => void) {}
  get state() { return this.steps[this.at]; }
  pushState(state: unknown) { this.steps.splice(++this.at, Infinity, state); }
  replaceState(state: unknown) { this.steps[this.at] = state; }
  go(by = 0) { if (by && this.steps[this.at + by] !== undefined) { this.at += by; this.landed(this.steps[this.at]); } }
  back() { this.go(-1); }
  forward() { this.go(1); }
  /** What setting `location.hash` does. */
  jump() { this.steps.splice(++this.at, Infinity, null); this.landed(null); }
  /** The browser's own buttons, which the page's script never sees pressed. */
  browserBack() { History.prototype.go.call(this, -1); }
  browserForward() { History.prototype.go.call(this, 1); }
}

/** Runs a page and the script the viewer adds to it, and collects what it tells the viewer. */
function page(body: string, scroll: FrameScroll | null = null) {
  const window = new Window({ url: "https://app.example.com/home?pgItem=x" });
  const { document } = window;
  document.body.innerHTML = body;
  // A mockup's own script: pressing a state picks it.
  const states = [...document.querySelectorAll("[data-bh-state]")];
  for (const el of states) {
    el.addEventListener("click", () => states.forEach((other) => other.setAttribute("aria-pressed", String(other === el))));
  }
  const said: Message[] = [];
  const parent = { postMessage: (message: Message) => { said.push(message); } };
  Object.defineProperty(window, "parent", { value: parent });
  Object.defineProperty(window, "history", { get: () => history });
  const script = [...withScrollBridge("", scroll).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((found) => found[1]).join("\n");
  const history = new History((state) => window.dispatchEvent(Object.assign(new window.Event("popstate"), { state })));
  const names = ["History", "window", "document", "getComputedStyle", "requestAnimationFrame", "ResizeObserver", "Element", "URL", "FocusEvent", "__name"];
  new Function(...names, `const parent = p => p, name = "page", close = null, history = [], addEventListener = null;\n${script}`)(History, window, document, window.getComputedStyle.bind(window),
    (run: () => void) => run(), undefined, window.Element, URL, window.FocusEvent, (fn: unknown) => fn); // __name: added by the test loader
  const press = (selector: string) => {
    const event = new window.MouseEvent("click", { bubbles: true, cancelable: true });
    document.querySelector(selector)!.dispatchEvent(event);
    return event.defaultPrevented;
  };
  Object.defineProperty(window, "scrollY", { configurable: true, writable: true, value: 0 });
  window.scrollTo = ((to: { top: number }) => { Object.assign(window, { scrollY: to.top }); }) as never;
  return { press, window, history,
    scrollTo: (y: number) => { Object.assign(window, { scrollY: y }); window.dispatchEvent(new window.Event("scroll")); },
    bars: (pad: number, cover: number) => window.dispatchEvent(Object.assign(new window.Event("message"), { source: parent, data: { type: BARS_MESSAGE, pad, cover } })),
    backs: () => said.filter((m) => m.type === REACH_MESSAGE && m.what === "escape").length,
    links: () => said.filter((m) => m.type === LINK_MESSAGE).map((m) => m.href),
    picked: () => said.filter((m) => m.type === SCROLL_MESSAGE).at(-1)?.picked,
    pressed: () => document.querySelector("[aria-pressed=true]")?.textContent };
}

test("a page that redraws on focus does so after the press that gave it focus, not during it (TASK-4926)", async () => {
  const { window, press } = page(`<button>Tick</button>`);
  const seen: string[] = [];
  window.addEventListener("focus", () => seen.push("redraw"));
  window.document.addEventListener("click", () => seen.push("click"));
  const fire = (type: string) => window.dispatchEvent(type === "focus" || type === "blur" ? new window.FocusEvent(type) : new window.Event(type));
  const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
  // A mouse's focus comes before the button is let go, a finger's after.
  for (const order of [["pointerdown", "focus", "pointerup"], ["pointerdown", "pointerup", "focus"]]) {
    order.forEach(fire);
    press("button");
    await settle();
    assert.deepEqual(seen.splice(0), ["click", "redraw"]);
  }
  fire("focus"); // by itself: at once
  assert.deepEqual(seen.splice(0), ["redraw"]);
  ["pointerdown", "focus", "pointercancel"].forEach(fire); // became a scroll: no click to wait for
  await settle();
  assert.deepEqual(seen.splice(0), ["redraw"]);
  ["pointerdown", "focus", "blur", "pointercancel"].forEach(fire);
  await settle();
  assert.deepEqual(seen, []);
});

test("links in a page are handed to the viewer; jumps and links the page handles are not (TASK-4276)", () => {
  const { press, links } = page(`<a id="app" href="/tasks"><b>Tasks</b></a><a id="tab" target="_blank" href="https://example.org/a">Site</a>
    <a id="jump" href="#far">Far</a><p id="far"></p><a id="mail" href="mailto:a@example.org">Mail</a>
    <a id="file" download href="/x.txt">File</a><button id="plain">Plain</button>`);
  assert.equal(press("#app b"), true, "the frame itself must not follow it");
  assert.equal(press("#tab"), true);
  press("#jump");
  assert.equal(press("#mail"), false);
  assert.equal(press("#file"), false);
  press("#plain");
  assert.deepEqual(links(), ["https://app.example.com/tasks", "https://example.org/a"]);
});

test("a page drawn again, as when the phone turns, keeps the mockup state that was picked (TASK-4276)", () => {
  const body = `<button data-bh-state="Before" aria-pressed="true">Before</button><button data-bh-state="After &lt;/script&gt;" aria-pressed="false">After</button>`;
  const first = page(body);
  assert.deepEqual(first.picked(), ["Before"]);
  first.press("button:last-child");
  assert.deepEqual(first.picked(), ["After </script>"]);
  assert.equal(page(body, { x: 0, y: 40, picked: first.picked() }).pressed(), "After");
  assert.equal(page(body, { x: 0, y: 40, picked: ["Gone in the new version"] }).pressed(), "Before");
});

test("a Back that lands in the page is passed on, however soon; the page's own steps are not (TASK-4290)", () => {
  const { press, history, backs } = page(`<button id="tab">Tab</button>`);
  press("#tab"); history.jump(); history.jump();
  assert.equal(backs(), 0);
  press("#tab"); history.browserBack();
  assert.equal(backs(), 1, "straight after a press in the page");
  history.jump(); // takes the place of the step just left, so the history is no longer than before
  assert.equal(backs(), 1);
  history.back();
  assert.equal(backs(), 1, "the page's own back button");
  history.browserBack();
  assert.equal(backs(), 2, "to where the page started");
  history.pushState(null); history.pushState({ tab: 2 }); history.browserBack();
  assert.equal(backs(), 3, "steps the page adds without an event");
  history.browserForward();
  assert.equal(backs(), 3, "Forward closes nothing");
  history.browserBack();
  assert.equal(backs(), 4);
});

test("steps are counted from before the page's own scripts, wherever its head starts (TASK-4290)", () => {
  const before = (html: string) => withScrollBridge(html, null).split("<script>")[0];
  for (const start of [`<!doctype html>\n<html lang="en">\n<head data-x="a>b">`, "<!DOCTYPE html>", "<!-- note --><!doctype html><html>", ""]) {
    assert.equal(before(`${start}<title>Page</title><script>history.pushState(1, "")</script>`), start);
  }
  assert.equal(before("<header>Hi</header>"), "");
});

test("a page's forms can't go anywhere, and nothing comes before its doctype (TASK-5099)", () => {
  const policy = `<meta http-equiv="Content-Security-Policy" content="form-action 'none'">`;
  const rests = ["<html>\n<head><title>Page</title>", "<head-banner>Hi</head-banner>", '<html a=b"c><body><p title="d">', "\u00a0Hi", "<!--><p>Hi</p><!-- --><!doctype html>", "<!-- a --><p>Hi</p><!-- b --><!doctype html>"];
  for (const start of ["<!doctype html>", "<!-- note -->\n<!DOCTYPE html>", "<!--><!doctype html>", ""]) {
    for (const rest of rests) assert.equal(withFormsKeptInPage(start + rest), start + policy + rest);
  }
});

test("the page never sees the mark on its steps, and its own back button leading nowhere claims no later Back (TASK-4290)", () => {
  const { window, history, backs } = page("");
  const seen: unknown[] = [];
  window.addEventListener("popstate", (event) => seen.push((event as unknown as { state: unknown }).state));
  assert.equal(history.state, null);
  history.pushState({ tab: 1 }); assert.deepEqual(history.state, { tab: 1 });
  history.pushState(null); assert.equal(history.state, null);
  history.browserBack(); history.browserBack();
  assert.deepEqual(seen, [{ tab: 1 }, null]);
  history.jump();
  const before = backs();
  // Each leads nowhere: past the newest step, before the first, or no step at all.
  for (const nowhere of [() => history.forward(), () => history.go(1), () => history.go(-9), () => history.go(0)]) {
    history.jump(); nowhere(); history.browserBack();
  }
  assert.equal(backs(), before + 4);
});

/** A mockup's screen: runs its script, and passes what it says to `hear`. */
function screen(hear: (data: unknown) => void) {
  const window = new Window();
  Object.defineProperty(window, "parent", { value: { postMessage: hear } });
  new Function("document", "window", "__name", "const parent = null;" + SCREEN_SCRIPT.replace(/<\/?script>/g, ""))(
    window.document, window, (fn: unknown) => fn);
  const key = async (name: string) => {
    window.document.body.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
    await new Promise((done) => setTimeout(done, 5));
  };
  return { window, key };
}

test("Escape pressed inside a mockup's screen reaches the viewer, also after another state is picked (TASK-4813)", async () => {
  const { window, backs } = page(`<div id="screen"></div>`);
  const place = window.document.querySelector("#screen")!;
  /** Draws a new frame, as picking a state does. */
  const draw = () => {
    const source = {};
    const frame = window.document.createElement("iframe");
    Object.defineProperty(frame, "contentWindow", { value: source });
    place.replaceChildren(frame);
    return screen((data) => window.dispatchEvent(Object.assign(new window.Event("message"), { source, data })));
  };
  const first = draw();
  await first.key("a");
  assert.equal(backs(), 0, "only Escape");
  await first.key("Escape");
  assert.equal(backs(), 1);
  const second = draw();
  await second.key("Escape");
  assert.equal(backs(), 2);
  await first.key("Escape");
  assert.equal(backs(), 2, "a frame that isn't in the page has no say");
  // The mockup's own menu closes on it, wherever it listens.
  second.window.addEventListener("keydown", (event) => event.preventDefault());
  await second.key("Escape");
  assert.equal(backs(), 2, "an Escape the mockup handles is its own");
});

test("a page's own fixed menu keeps right below the viewer's bars as they scroll off (TASK-4145)", () => {
  const { window, scrollTo, bars } = page(`<nav style="position:fixed;top:0px;transition-property:color">Menu</nav><p style="position:fixed;top:400px">Low</p>`);
  const [nav, low] = [...window.document.querySelectorAll<never>("nav,p")] as unknown as HTMLElement[];
  bars(150, 0);
  assert.equal(nav!.style.top, "150px");
  for (const y of [1, 60, 149]) {
    scrollTo(y);
    assert.equal(nav!.style.top, `${150 - y}px`);
    assert.equal(nav!.style.transitionProperty, "none", "its own easing would trail behind");
  }
  scrollTo(700);
  assert.deepEqual([nav!.style.top, nav!.style.transitionProperty], ["0px", "color"]);
  bars(150, 90);
  assert.equal(nav!.style.top, "90px", "the bars came back over the page");
  bars(150, 0);
  scrollTo(40);
  assert.equal(nav!.style.top, "110px");
  bars(0, 0);
  assert.deepEqual([nav!.style.top, nav!.style.transitionProperty, low!.style.top], ["0px", "color", "400px"], "a picture of the page shows it as it is");
});
