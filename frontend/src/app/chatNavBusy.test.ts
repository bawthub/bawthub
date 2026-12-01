import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { chatNavBusyState, chatNavJumpTarget } from "./chatNavBusy";

const css = readFileSync(new URL("./globals.css", import.meta.url), "utf8");
const nav = readFileSync(new URL("./AppMainNav.tsx", import.meta.url), "utf8");

test("idle chat link keeps its plain name", () => {
  assert.deepEqual(chatNavBusyState("Chat", 0), { busy: false, countLabel: "0 bots in turn", linkLabel: "Chat" });
});

test("busy chat link exposes the count in its accessible name", () => {
  assert.deepEqual(chatNavBusyState("Chat", 1), { busy: true, countLabel: "1 bot in turn", linkLabel: "Chat, 1 bot in turn" });
  assert.equal(chatNavBusyState("Chat", 4).linkLabel, "Chat, 4 bots in turn");
});

test("busy state is a static style, never a continuous animation (TASK-1355)", () => {
  assert.match(nav, /data-busy=\{chatState\?\.busy \? "true" : undefined\}/);
  assert.doesNotMatch(nav, /animate-chat-busy/);
  assert.doesNotMatch(css, /animate-chat-busy|chat-busy-pulse/);
  const rules = [...css.matchAll(/([^{}]*data-busy="true"[^{}]*)\{([^}]*)\}/g)];
  assert.ok(rules.length > 0, "busy pill style exists");
  for (const [, selector, declarations] of rules) {
    // The pill/capsule itself stays static; only its icon may move (below).
    if (isBusyIconRule(selector)) continue;
    assert.doesNotMatch(declarations, /\b(?:animation|transform)\s*:/, selector.trim());
  }
});

// The one allowed motion: a transform-only tilt on the busy Chat icon's own
// svg layer, gated on prefers-reduced-motion: no-preference. Moving a
// composited child doesn't re-blur the capsule the way TASK-1355's loop did.
function isBusyIconRule(selector: string) {
  return /data-busy="true"\][^,{]*>\s*svg\s*$/.test(selector.trim());
}

test("busy Chat icon motion is svg-only, transform-only and reduced-motion gated", () => {
  const iconRules = [...css.matchAll(/([^{}]*data-busy="true"[^{}]*)\{([^}]*)\}/g)].filter(([, sel]) => isBusyIconRule(sel));
  assert.ok(iconRules.length > 0, "busy icon rule exists");
  for (const match of iconRules) {
    const before = css.slice(0, match.index);
    const mediaAt = before.lastIndexOf("@media");
    assert.ok(mediaAt >= 0, "icon rule is inside a media block");
    const media = before.slice(mediaAt, before.indexOf("{", mediaAt));
    assert.match(media, /prefers-reduced-motion:\s*no-preference/);
    assert.equal(before.slice(before.indexOf("{", mediaAt) + 1).includes("}"), false, "icon rule sits directly in that media block");
    const name = /animation\s*:\s*([\w-]+)/.exec(match[2])?.[1];
    assert.ok(name, "icon rule names its keyframes");
    const frames = new RegExp(`@keyframes\\s+${name}\\s*\\{([\\s\\S]*?)\\n\\}`).exec(css)?.[1] ?? "";
    assert.ok(frames.length > 0, `keyframes ${name} exist`);
    for (const [, body] of frames.matchAll(/\{([^}]*)\}/g)) {
      assert.match(body, /^\s*transform\s*:[^;]*;?\s*$/, `keyframes ${name} only change transform`);
    }
  }
});

test("the Chat link carries no animation class, busy or not (TASK-1355)", () => {
  // The opening <Link …> tag that renders data-busy, up to its first child.
  const busyAt = nav.indexOf("data-busy=");
  const tag = nav.slice(nav.lastIndexOf("<Link", busyAt), nav.indexOf("<NavIcon", busyAt));
  assert.ok(tag.includes("className="), "found the Chat link's opening tag");
  assert.doesNotMatch(tag, /animate-|animation/);
  // Nor may the busy state toggle an animation anywhere else in the nav.
  for (const line of nav.split("\n").filter((l) => /chatState|activeBotCount/.test(l))) {
    assert.doesNotMatch(line, /animate-|animation/, line.trim());
  }
});

test("no tools-subnav-pill CSS rule declares an infinite animation", () => {
  for (const [, selector, declarations] of css.matchAll(/([^{}]*tools-subnav-pill[^{}]*)\{([^}]*)\}/g)) {
    if (isBusyIconRule(selector)) continue; // icon-only tilt, checked above
    assert.doesNotMatch(declarations, /animation[^;]*infinite/, `infinite animation on ${selector.trim()}`);
  }
});

// Chat click target. Coming back to Chat from another page returns to the
// chat you left; only a click while already in chat jumps between busy bots.
const order = ["alpha", "bravo", "charlie", "delta"];

test("outside chat, the Chat link never jumps to a busy bot", () => {
  assert.equal(chatNavJumpTarget("/tools", order, new Set(["charlie"])), null);
  assert.equal(chatNavJumpTarget("/", order, new Set(["charlie", "alpha"])), null);
  assert.equal(chatNavJumpTarget("/chatter", order, new Set(["charlie"])), null);
});

test("in an idle bot's chat, Chat jumps to the first busy bot in rail order", () => {
  assert.equal(chatNavJumpTarget("/chat/bravo", order, new Set(["delta", "charlie"])), "charlie");
  assert.equal(chatNavJumpTarget("/chat/bravo/threads", order, new Set(["alpha"])), "alpha");
});

test("in a busy bot's chat, Chat cycles to the next busy bot and wraps", () => {
  const busy = new Set(["alpha", "charlie", "delta"]);
  assert.equal(chatNavJumpTarget("/chat/alpha", order, busy), "charlie");
  assert.equal(chatNavJumpTarget("/chat/charlie", order, busy), "delta");
  assert.equal(chatNavJumpTarget("/chat/delta", order, busy), "alpha");
});

test("no jump when nothing is busy or the only busy bot is the open one", () => {
  assert.equal(chatNavJumpTarget("/chat/bravo", order, new Set()), null);
  assert.equal(chatNavJumpTarget("/chat/charlie", order, new Set(["charlie"])), null);
  assert.equal(chatNavJumpTarget("/chat", order, new Set()), null);
});

test("encoded slugs in the chat path are matched decoded", () => {
  assert.equal(chatNavJumpTarget("/chat/my%20bot", ["my bot", "charlie"], new Set(["my bot", "charlie"])), "charlie");
});
