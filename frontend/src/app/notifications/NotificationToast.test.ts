import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import NotificationToast from "./NotificationToast";
import { RelayLane } from "./InterBotRelay";
import type { Notification, RelayPhase } from "@/lib/notifications/useNotificationStore";

const base: Notification = {
  id: "test", message: "Continuing", tone: "info", durationMs: 120_000, createdAt: 1, count: 1,
  relay: { from: "al", to: "al", phase: "working", kind: "model-switch" },
};
function render(notification: Notification, foldedCount = 0) {
  const client = new QueryClient();
  try {
    return renderToStaticMarkup(createElement(MemoryRouter, null,
      createElement(QueryClientProvider, { client },
        createElement(NotificationToast, { notification, foldedCount, onOpen() {}, onDismiss() {}, onDismissRelays() {} }))));
  } finally { client.clear(); }
}

test("every relay phase has an accessible 44px dismissal control", () => {
  for (const phase of ["queued", "sending", "working", "handoff", "sent", "stopped", "uncertain", "failed", "cancelled"] as RelayPhase[]) {
    const html = render({ ...base, durationMs: phase === "failed" ? null : 120_000,
      relay: { from: "al", to: "snark", phase } });
    assert.match(html, /aria-label="Dismiss event"/);
    assert.match(html, /does not stop work/);
    assert.match(html, /h-11 w-11/);
  }
});

test("floating relay status and dismissal use solid foreground colors", () => {
  const html = render({ ...base, relay: { from: "al", to: "snark", phase: "queued" } });
  assert.doesNotMatch(html, /text-white\/(?:70|90)/);
  assert.match(html, /relay-dismiss[^"]*text-white /);
  assert.match(html, /lucide-clock[^>]*text-white/);
});

test("async handoff shows recipient badges without a caption or delivered check", () => {
  const html = render({ ...base, relay: { from: "al", to: "snark", phase: "handoff", replyMode: "async", deliveryMode: "turn" } });
  assert.match(html, /data-phase="handoff"/);
  assert.match(html, /al to snark: Handed off/);
  assert.match(html, /text-sky-300/);
  assert.match(html, /data-reply-mode="async"/);
  assert.match(html, /lucide-send/);
  assert.doesNotMatch(html, /relay-caption|Handed off<\/span>/);
  assert.doesNotMatch(html, /text-emerald-300|Delivered/);
});

test("relay dismiss is a corner badge rather than a separate column", () => {
  const html = render(base);
  assert.match(html, /relay-toast/);
  assert.match(html, /relay-dismiss group absolute -right-4 -top-3\.5 z-20 flex h-11 w-11/);
  assert.doesNotMatch(html, /sm:mr-11|relay-caption/);
});

test("relay dismiss badge is dark, ringed and crisp", () => {
  const html = render({ ...base, relay: { from: "al", to: "snark", phase: "failed" } });
  assert.match(html, /<li data-phase="failed"/); // Ring follows the pill's rim colour.
  const chip = html.match(/class="relay-dismiss[^"]*"[^>]*><span class="([^"]*)"/)?.[1] ?? "";
  assert.match(chip, /(?:^| )relay-dismiss-badge(?: |$)/);
  assert.match(chip, /(?:^| )h-5 w-5(?: |$)/);
  assert.doesNotMatch(chip, /bg-slate-950\/40/);
});

test("connector distinguishes reply mode through every delivery phase without extra avatar badges", () => {
  for (const phase of ["queued", "sending", "working", "handoff", "sent", "stopped", "uncertain", "failed", "cancelled"] as RelayPhase[]) {
    for (const replyMode of ["async", "waited"] as const) {
      const html = render({ ...base, relay: { from: "al", to: "snark", phase, replyMode } });
      assert.match(html, new RegExp(`data-reply-mode="${replyMode}"`));
      assert.match(html, replyMode === "waited" ? /lucide-move-horizontal/ : /lucide-arrow-right/);
      assert.match(html, /class="relay-arrows"[^>]*data-reply-mode=/);
      assert.doesNotMatch(html, /relay-mode|lucide-chevron-right/);
      assert.equal((html.match(/class="relay-badge /g) ?? []).length, 1);
      assert.match(html, replyMode === "waited" ? /Synchronous · waits for reply/ : /Asynchronous · no reply wait/);
      assert.match(html, /relay-badge/);
      assert.doesNotMatch(html, /relay-caption/);
    }
  }
});

test("stopped after start has an amber badge and never shows a delivered check", () => {
  const html = render({ ...base, tone: "warning", relay: {
    from: "al", to: "snark", phase: "stopped", deliveryMode: "turn" } });
  assert.match(html, /data-phase="stopped"/);
  assert.match(html, /Stopped after it ran/);
  assert.match(html, /text-amber-300/);
  assert.doesNotMatch(html, /lucide-check|Delivered · bot’s turn completed/);
});

test("old deliveries and model switches do not invent a reply mode", () => {
  assert.doesNotMatch(render(base), /data-reply-mode/);
  assert.doesNotMatch(render({ ...base, relay: { from: "al", to: "snark", phase: "working" } }), /data-reply-mode/);
});

test("model continuation shows a single bot without directional conversation arrows", () => {
  const html = render(base);
  assert.match(html, /Model switch/);
  assert.match(html, /Continuation|Continuing/);
  assert.doesNotMatch(html, /relay-arrows|al to al/);
  const normal = render({ ...base, relay: { from: "al", to: "snark", phase: "working" } });
  assert.match(normal, /relay-arrows/);
  assert.match(normal, /al to snark/);
});

test("model continuation terminal label distinguishes steer acceptance from turn completion", () => {
  assert.match(render({ ...base, relay: { ...base.relay!, phase: "sent", deliveryMode: "turn" } }), /Continuation finished/);
  assert.match(render({ ...base, relay: { ...base.relay!, phase: "sent", deliveryMode: "steer" } }), /Continuation accepted/);
});

test("live relay exposes each bot as a native chat link, outside the event-log button", () => {
  const html = render({ ...base, relay: { from: "al", to: "snark", phase: "working" } });
  assert.match(html, /role="group" aria-label="al to snark:/);
  assert.match(html, /<a[^>]*aria-label="Open al chat"[^>]*href="\/chat\/al"/);
  assert.match(html, /<a[^>]*aria-label="Open snark chat"[^>]*href="\/chat\/snark"/);
  assert.equal((html.match(/<a /g) ?? []).length, 2);
  for (const button of html.matchAll(/<button\b[^>]*>[\s\S]*?<\/button>/g)) {
    assert.doesNotMatch(button[0], /<a\b|<button\b[\s\S]*<button\b/);
  }
  assert.match(html, /title="Open event log"[^>]*><\/button>/);
  assert.match(html, /pointer-events-none/);
  assert.match(html, /pointer-events-auto relative -my-px inline-flex h-11 min-w-11/);
  assert.match(html, /focus-visible:outline-offset-2/);
  assert.match(html, /h-11 pl-1 pr-3/); // Pill hugs its content; no reserved inner gutters.
});

test("a reminder or the app itself is named in words and has no chat to open (TASK-4327)", () => {
  for (const [from, name] of [["scheduler:658c2242a68d916bb7", "Scheduled"], ["system", "System"]]) {
    for (const phase of ["queued", "working", "sent", "failed"] as RelayPhase[]) {
      const html = render({ ...base, relay: { from, to: "snark", phase } });
      assert.match(html, new RegExp(`aria-label="${name} to snark:`));
      assert.doesNotMatch(html, /scheduler:|658c2242/);
      assert.deepEqual([...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]), ["/chat/snark"]);
    }
  }
});

test("model-switch notice links only its visible bot and safely encodes unknown slugs", () => {
  const html = render({ ...base, relay: { from: "hidden", to: "new bot/a", phase: "working", kind: "model-switch" } });
  assert.equal((html.match(/<a /g) ?? []).length, 1);
  assert.match(html, /href="\/chat\/new%20bot%2Fa"/);
  assert.match(html, /aria-label="Open new bot\/a chat"/);
  assert.doesNotMatch(html, /\/chat\/hidden/);
});

test("folded count is a sender-avatar badge; one X dismisses", () => {
  // Model-switch pills have no sender avatar and keep the corner count.
  assert.match(render(base, 3), /title="Open event log" class="absolute left-0 top-0 z-10[^"]*">\+3<\/button>/);
  const html = render({ ...base, relay: { from: "al", to: "snark", phase: "working" } }, 3);
  assert.equal((html.match(/aria-label="Dismiss event"/g) ?? []).length, 1);
  assert.equal((html.match(/aria-label="Open event log: 3 earlier live events"/g) ?? []).length, 1);
  // Same size/corner as the target's status badge, inside the sender chip.
  assert.match(html, /aria-label="Open al chat"[\s\S]*?<span aria-hidden="true" class="pointer-events-none absolute -bottom-1 -right-1 z-10 flex h-4 min-w-4[^"]*">\+3<\/span>/);
  assert.doesNotMatch(html, /title="Open event log" class="absolute left-0 top-0/);
  assert.match(html, /relay-toast[^"]*max-w-full/); // Use the host's measured lane.
  assert.doesNotMatch(html, /100vw-9rem/);
  const liClass = (markup: string) => markup.match(/<li [^>]*class="([^"]*)"/)?.[1];
  assert.equal(liClass(html), liClass(render({ ...base, relay: { from: "al", to: "snark", phase: "working" } }))); // Folding must not change measured width.
  assert.doesNotMatch(liClass(html) ?? "", /(?:^| )p[lrx]-/); // No side gutters.
  assert.match(html, /--event-decay-ms:120000ms/);
  assert.doesNotMatch(render({ ...base, durationMs: null }), /event-decay-bar/);
});

test("linked relay preserves the 44px visual height without stacking link height and padding", () => {
  for (const folded of [0, 4]) {
    const html = render({ ...base, relay: { from: "nova", to: "codex", phase: "sent" } }, folded);
    const lane = html.match(/class="([^"]*relay-floating[^"]*)"/)?.[1];
    assert.ok(lane);
    assert.match(lane, /(?:^| )h-11(?: |$)/);
    assert.doesNotMatch(lane, /(?:^| )py-\d/);
    const links = [...html.matchAll(/<a[^>]*class="([^"]*)"/g)];
    assert.equal(links.length, 2);
    for (const [, classes] of links) {
      assert.match(classes, /(?:^| )h-11(?: |$)/);
      assert.match(classes, /(?:^| )-my-px(?: |$)/); // Span the border, not an extra row.
    }
  }
});

test("long live party names truncate without losing the accessible full name", () => {
  const html = render({ ...base, relay: { from: "long-sender-name", to: "long-recipient-name", phase: "queued" } }, 2);
  assert.match(html, /aria-label="Open long-sender-name chat"/);
  assert.match(html, /aria-label="Open long-recipient-name chat"/);
  assert.equal((html.match(/class="truncate"/g) ?? []).length, 2);
  assert.match(html, /min-w-0 max-w-full/);
  assert.doesNotMatch(html, /min-width:\d+ch/); // Labels yield, not avatars.
});

test("live relay keeps original 32px avatars, 24px connector and 16px status badge", () => {
  for (const phase of ["working", "sent"] as const) {
    const html = render({ ...base, relay: { from: "snark", to: "byte", phase, replyMode: "waited" } }, 2);
    assert.equal((html.match(/w-8 h-8/g) ?? []).length, 2);
    assert.match(html, /lucide-move-horizontal[^"]*h-6 w-6/);
    assert.match(html, /relay-badge[^"]*h-4 w-4/);
    assert.doesNotMatch(html, /data-compact|data-narrow/);
  }
});

test("compact history receipts remain non-interactive images", () => {
  const client = new QueryClient();
  try {
    const html = renderToStaticMarkup(createElement(QueryClientProvider, { client },
      createElement(RelayLane, { relay: { from: "snark", to: "byte", phase: "working" }, compact: true })));
    assert.match(html, /role="img"/);
    assert.equal((html.match(/w-5 h-5/g) ?? []).length, 2);
    assert.match(html, /lucide-arrow-right[^"]*h-4 w-4/);
    assert.match(html, /relay-badge[^"]*h-3 w-3/);
    assert.match(html, /data-compact="true"/);
    assert.doesNotMatch(html, /<a\b|<button\b/);
  } finally { client.clear(); }
});
