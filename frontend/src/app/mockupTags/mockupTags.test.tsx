import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test, { after, before } from "node:test";
import { QueryClient } from "@tanstack/react-query";
import { Window } from "happy-dom";
import { APP_STYLES_MARK, closeSelfClosing, dedent, expandPage, fillAppStyles, FRAME_HEAD_END, hasMockupTags, type RenderTag } from "./expand";
import { SCREEN_SCRIPT } from "./innerScroll";

const window = new Window({ url: "http://localhost/" });
Object.assign(globalThis, {
  window, document: window.document, localStorage: window.localStorage, DOMParser: window.DOMParser,
});
// The runner stands in for CSS modules; the components' plain stylesheets need the same.
registerHooks({
  load: (url, context, next) => (/(?<!\.module)\.css$/.test(url.split("?")[0])
    ? { format: "commonjs", source: "", shortCircuit: true } : next(url, context)),
});
// The app modules keep timers and channels open; nothing here waits on them.
after(() => setTimeout(() => process.exit(), 200));

const app = new QueryClient();
app.setQueryData(["bots"], [{ slug: "robin", name: "Robin", color: "#22aa66", avatar: null }]);
let draw: RenderTag;
let names: string[];
before(async () => {
  const tags = await import("./tags");
  draw = tags.createRenderTag(app);
  names = tags.MOCKUP_TAG_NAMES;
});
const words = (html: string) => html.replace(/<style[\s\S]*?<\/style>|<[^>]+>/g, " ").replace(/\s+/g, " ");
const echo: RenderTag = ({ name, attrs, text, slot }) =>
  name === "bh-box" ? `<section title="${attrs.title ?? ""}">${slot}</section>` : name === "bh-text" ? `<pre>${text}</pre>` : null;

test("a page without tags is returned byte for byte", () => {
  const html = "<!DOCTYPE html>\n<p>plain <b>page</p>";
  assert.equal(hasMockupTags(html), false);
  assert.equal(expandPage(html, echo), html);
});

test("a self-closing tag doesn't swallow what follows it", () => {
  assert.equal(closeSelfClosing('<bh-box title="a > b" on/><p>after</p>'), '<bh-box title="a > b" on></bh-box><p>after</p>');
  assert.match(expandPage('<bh-box title="x"/><p>after</p>', echo), /<section title="x"><\/section><p>after<\/p>/);
});

test("nested tags are drawn inside the outer tag's content", () => {
  assert.match(expandPage('<bh-box title="out">hi <bh-box title="in">deep</bh-box></bh-box>', echo),
    /<section title="out">hi <section title="in">deep<\/section><\/section>/);
});

test("id, class, data and handler attributes land on the drawn element", () => {
  const html = expandPage('<bh-box id="a" class="mt-2" data-x="1" onclick="go()">x</bh-box>', echo);
  assert.match(html, /<section[^>]*id="a"/);
  assert.match(html, /<section[^>]*class="mt-2"/);
  assert.match(html, /<section[^>]*onclick="go\(\)"/);
});

test("an unknown tag says so and keeps its content", () => {
  const html = expandPage("<bh-nope>kept</bh-nope>", echo);
  assert.match(html, /Unknown tag &lt;bh-nope&gt;/);
  assert.match(html, /kept/);
});

test("dedent removes the common indentation only", () => {
  assert.equal(dedent("\n    one\n      two\n  "), "one\n  two");
  assert.equal(dedent("one\n    two"), "one\ntwo");
});

test("bh-tool-card draws the app's own tool card", () => {
  const html = expandPage('<bh-tool-card tool="Bash" command="git status" seconds="2">nothing to commit</bh-tool-card>', draw);
  assert.match(html, /tool-card/);
  assert.match(html, /git/);
  assert.match(html.replace(/<[^>]+>/g, ""), /nothing to commit/);
});

test("every tag draws, with and without attributes", () => {
  for (const name of names) {
    const html = expandPage(`<${name} bot="robin" from="robin" label="Volume" options="A|B">text</${name}>`, draw);
    assert.doesNotMatch(html, /data-bh-note/, name);
    assert.doesNotMatch(expandPage(`<${name}></${name}>`, draw), /data-bh-note/, `${name} bare`);
  }
});

test("a value the component doesn't have is named, not guessed", () => {
  assert.match(words(expandPage('<bh-button variant="purple">Go</bh-button>', draw)), /variant="purple" isn't one of primary/);
});

test("the top bar draws with the controls on its right, which Home leaves out", () => {
  const html = expandPage('<bh-top-bar route="/chat/robin"/>', draw);
  assert.doesNotMatch(html, /data-bh-note/);
  assert.match(html, /data-app-header-controls/);
});

test("TASK-4085: tags outside a page are drawn for a phone when the page is phone-wide", () => {
  const bar = '<bh-top-bar route="/chat/robin"/>';
  const phone = expandPage(bar, draw, true);
  assert.match(phone, /data-phone-nav="true"/, "labelled sections");
  assert.match(phone, /aria-label="Show controls"/, "the controls are folded to their tab");
  assert.ok(phone.includes("--phone-nav-trailing:48px"));
  assert.doesNotMatch(expandPage(bar, draw), /data-phone-nav="true"|--phone-nav-trailing:48px/, "wide: as before");
  assert.match(expandPage('<bh-composer bot="robin">Hi</bh-composer>', draw, true), /aria-label="Clear/, "every tag, not just the bar");
  const frames = Array.from(new DOMParser().parseFromString(expandPage(`<bh-page>${bar}</bh-page>`, draw, true), "text/html")
    .querySelectorAll("iframe"), (el) => /data-phone-nav="true"/.test(el.getAttribute("srcdoc") ?? ""));
  assert.deepEqual(frames, [true, false], "a page still draws both its frames");
});

test("a row holds the controls written inside it", () => {
  const html = expandPage('<bh-row label="Sound" description="Plays a chime"><bh-switch label="Sound" on></bh-switch></bh-row>', draw);
  assert.match(words(html), /Sound Plays a chime On/);
  assert.match(html, /role="switch" aria-checked="true"/);
});

test("bot tags use the app's own bot record", () => {
  assert.match(words(expandPage('<bh-bot-chip bot="robin"/>', draw)), /Robin/);
  assert.match(words(expandPage('<bh-message from="robin">Hello **there**</bh-message>', draw)), /Hello there/);
});

test("the composer shows its draft as text, never as markup", () => {
  assert.match(expandPage("<bh-composer bot=\"robin\">a &lt;b&gt; $&amp;</bh-composer>", draw), /<textarea[^>]*>a &lt;b&gt; \$&amp;<\/textarea>/);
});

test("a draft draws the composer as filled: Send ready, and Clear on a phone", () => {
  const phone = (draft: string) => new DOMParser().parseFromString(expandPage(`<bh-page only="phone"><bh-composer bot="robin">${draft}</bh-composer></bh-page>`, draw), "text/html")
    .querySelector("iframe")?.getAttribute("srcdoc") ?? "";
  const send = (html: string) => /<button[^>]*aria-label="Send message"[^>]*>/.exec(html)?.[0];
  assert.match(phone("Hello"), /aria-label="Clear/);
  assert.doesNotMatch(phone(""), /aria-label="Clear/);
  assert.ok(send(phone("Hello")));
  assert.notEqual(send(phone("Hello")), send(phone("")));
});

test("the composer shows a context ring only for the sample size it is given", () => {
  const composer = (attrs: string) => expandPage(`<bh-composer bot="robin"${attrs}>Hi</bh-composer>`, draw);
  assert.doesNotMatch(composer(""), /data-context-ring/);
  assert.match(composer(' context="84k of 200k"'), /aria-label="Context: 84k of 200k used \(42%\)/);
  assert.match(composer(' context="249 of 1M"'), /Context: 249 of 1\.00M used \(0%\)/);
  assert.match(composer(' context="190k of 200k"'), /data-context-ring="red"/);
  assert.match(words(composer(' context="lots"')), /should read like "84k of 200k"/);
});

test("the composer shows the bot's history setting, on by default", () => {
  assert.match(expandPage('<bh-composer bot="robin"/>', draw), /lucide-message-circle/);
  app.setQueryData(["runtime-settings", "bot", "robin"], { settings: [{ key: "history_scope", value: "none" }] });
  assert.match(expandPage('<bh-composer bot="robin"/>', draw), /lucide-unplug/);
});

test("a page shows each state in a phone and a desktop frame", () => {
  const source = '<bh-page title="T"><p>shared</p><bh-state name="Before"><bh-top-bar/></bh-state><bh-state name="After">two</bh-state></bh-page>';
  const doc = new DOMParser().parseFromString(expandPage(source, draw), "text/html");
  const frames = Array.from(doc.querySelectorAll("iframe"), (el) => el.getAttribute("srcdoc") ?? "");
  assert.equal(frames.length, 2);
  for (const frame of frames) {
    assert.match(frame, /shared/);
    assert.ok(frame.includes(SCREEN_SCRIPT), "the screen reports its scrolling");
    assert.doesNotMatch(frame, /two|bh-state/);
  }
  assert.match(frames[0], /data-phone-nav="true"/);
  assert.doesNotMatch(frames[1], /data-phone-nav/);
  const after = doc.querySelector('[data-bh-state="After"]');
  assert.match(after?.getAttribute("data-bh-phone") ?? "", /shared.*two/);
});

test("the page's own styles reach every frame from above, inside or below it", () => {
  const css = '<style>.mine>b{content:"&"}</style>';
  const page = "<bh-page><bh-state name=\"A\">a</bh-state><bh-state name=\"B\">b</bh-state></bh-page>";
  const inside = page.replace("<bh-page>", `<bh-page>${css}`);
  for (const source of [`${css}${page}`, inside, `${page}${css}`, `${css}${page}${page}`]) {
    const doc = new DOMParser().parseFromString(expandPage(source, draw), "text/html");
    const frames = Array.from(doc.querySelectorAll("iframe"), (el) => el.getAttribute("srcdoc") ?? "");
    assert.equal(frames.length, source.split("<bh-page>").length * 2 - 2);
    for (const frame of frames) {
      assert.equal(frame.split(css).length, 2, "once per frame");
      assert.ok(!frame.includes(".bh-frames{"), "not the frames' own scaffolding");
    }
    if (source === inside) continue;
    // The picker reuses the first frame's head, so the other states have the styles too.
    for (const frame of frames) assert.ok(frame.indexOf(css) < frame.indexOf(FRAME_HEAD_END));
  }
});

test("a page's note can be opened in full, with or without states", () => {
  const page = (inner: string) => new DOMParser().parseFromString(expandPage(`<bh-page note="Try it">${inner}</bh-page>`, draw), "text/html");
  for (const doc of [page("x"), page('<bh-state name="A">a</bh-state><bh-state name="B">b</bh-state>')]) {
    assert.equal(doc.querySelector(".bh-note + .bh-more")?.textContent, "Read all");
    const script = doc.querySelector(".bh-page > script")?.textContent ?? "";
    assert.match(script, /noteFold/);
    assert.doesNotThrow(() => new Function(script));
  }
});

test("the app's styles reach the frames intact", () => {
  const css = '<style>a[b="c"]>d{content:"&"}</style>';
  const filled = fillAppStyles(expandPage("<bh-page>x</bh-page>", draw), css);
  assert.doesNotMatch(filled, new RegExp(APP_STYLES_MARK));
  const doc = new DOMParser().parseFromString(filled, "text/html");
  assert.ok(doc.querySelector("iframe")?.getAttribute("srcdoc")?.includes(css));
});
