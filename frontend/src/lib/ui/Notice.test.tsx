import { strict as assert } from "node:assert";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Notice, type NoticeTone } from "./Notice";

const html = (props: Partial<Parameters<typeof Notice>[0]> & { tone: NoticeTone }) =>
  renderToStaticMarkup(createElement(Notice, { children: "Message", ...props }));

test("errors interrupt, successes are read out, standing warnings and tips stay quiet", () => {
  assert.match(html({ tone: "error" }), /role="alert"/);
  assert.match(html({ tone: "success" }), /role="status"/);
  assert.doesNotMatch(html({ tone: "warning" }), /role=/);
  assert.doesNotMatch(html({ tone: "info" }), /role=/);
  assert.match(html({ tone: "warning", live: true }), /role="status"/);
  assert.doesNotMatch(html({ tone: "error", live: false }), /role=/);
});

test("long text wraps and stays selectable; Dismiss is a full touch target", () => {
  const box = html({ tone: "error", onDismiss: () => undefined, action: "Retry" });
  assert.match(box, /select-text \[overflow-wrap:anywhere\] basis-48/);
  assert.match(box, /aria-label="Dismiss"[^>]*pointer-coarse:h-11 pointer-coarse:w-11/);
  assert.doesNotMatch(html({ tone: "error" }), /<button/);
});

const src = fileURLToPath(new URL("../../", import.meta.url));
// These announce something but are not messages in a box.
const exempt = [
  // Inside the conversation, or fused to a composer or pane edge.
  "app/chat/GateRefusalCard.tsx", "app/chat/QueueHoldStrip.tsx", "app/chat/ThreadSwitcher.tsx",
  "app/diffs/FullFileViewer.tsx", "app/(app)/(dashboard)/repos/workspace/WorkspacePage.tsx",
  "app/chat/ApprovalFacts.tsx",
  // The menu bar's own counter and the viewer's floating pill.
  "app/SecondaryNavRows.tsx", "app/(app)/(dashboard)/playground/PlaygroundViewer.tsx",
  // A row in the picker's list.
  "app/(app)/(dashboard)/tools/bot-tags/_components/CapabilityPicker.tsx",
  // The setup step's own result, with its heading.
  "app/setup/ConnectStep.tsx",
  // A confirm step with its own buttons.
  "app/integrations/NextcloudTalkPanel.tsx",
];

test("a tinted, bordered message box is a Notice", () => {
  const tint = "(red|rose|amber|cyan|sky|emerald)-\\d+\\/";
  const found = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((path) => /\.tsx$/.test(path) && !/\.(test|browser)\.tsx$/.test(path) && !exempt.includes(path))
    .flatMap((path) => [...readFileSync(join(src, path), "utf8").matchAll(/<(?:div|p|span|section|aside|ul)\b[^<]*?\brole=(?:"(?:alert|status|note)"|\{)[^<]*/g)]
      .filter(([tag]) => new RegExp(`\\bborder-${tint}`).test(tag) && new RegExp(`\\bbg-${tint}`).test(tag))
      .map(([tag]) => `${path}: ${tag.slice(0, 80)}`));
  assert.deepEqual(found, []);
});
