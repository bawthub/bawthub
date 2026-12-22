import assert from "node:assert/strict";
import test from "node:test";

import { buildParts, hasInterleaving, turnToolCalls, type InterleavePart } from "./interleave";
import type { ToolActivityCall } from "./activity/agentActivity";

function tool(textOffset: number | undefined, index = 0): ToolActivityCall {
  return {
    key: `k${index}`,
    turnId: "turn-1",
    messageId: "m1",
    createdAt: "2026-06-20T00:00:00.000Z",
    index,
    iteration: 0,
    name: "Bash",
    arguments: {},
    result: null,
    status: "completed",
    ...(textOffset === undefined ? {} : { textOffset }),
  };
}

const kinds = (parts: InterleavePart[]) => parts.map((p) => p.type).join(",");
const texts = (parts: InterleavePart[]) =>
  parts.filter((p): p is { type: "text"; text: string } => p.type === "text").map((p) => p.text);

test("no interleaving without offsets → single text part (legacy fallback)", () => {
  assert.equal(hasInterleaving([tool(undefined)]), false);
  assert.deepEqual(buildParts("hello", [tool(undefined)]), [{ type: "text", text: "hello" }]);
});

test("committed turn splits text at the offset", () => {
  // "Let me check" is 12 chars; tool fired after all 12, then more text.
  const parts = buildParts("Let me check\n\nDone", [tool(12)]);
  assert.equal(kinds(parts), "text,tool,text");
  assert.deepEqual(texts(parts), ["Let me check", "\n\nDone"]);
});

test("interrupt splits the assistant turn at its submission offset", () => {
  const interrupt = {
    message: {
      id: "user-interrupt",
      role: "user" as const,
      content: "change direction",
      timestamp: "2026-06-20T00:00:01.000Z",
    },
    offset: 12,
  };
  const parts = buildParts("Let me check\n\nDone", [], {}, [interrupt]);
  assert.equal(kinds(parts), "text,interrupt,text");
  assert.deepEqual(texts(parts), ["Let me check", "\n\nDone"]);
  assert.equal(parts[1].type === "interrupt" && parts[1].interrupt.message.id, "user-interrupt");
});

test("same-offset tool and interrupt follow source timestamps", () => {
  const interrupt = {
    message: {
      id: "user-interrupt",
      role: "user" as const,
      content: "stop there",
      timestamp: "2026-06-20T00:00:01.000Z",
    },
    offset: 12,
  };
  const call = { ...tool(12), createdAt: "2026-06-20T00:00:02.000Z" };
  assert.equal(
    kinds(buildParts("Let me check\n\nDone", [call], {}, [interrupt])),
    "text,interrupt,tool,text",
  );
});

// TASK-1513: messages carry epoch seconds (number or numeric string) while tools
// carry ISO strings; a steer delivered while an already-started tool ran must
// render after that tool, live and after a reload.
for (const [label, steerTs] of [
  ["number", 1_781_913_605.25],
  ["numeric string", "1781913605.25"],
] as const) {
  test(`same-offset steer with epoch-seconds ${label} timestamp sorts by real time`, () => {
    const toolStartedIso = new Date(1_781_913_601_000).toISOString();
    const steer = (timestamp: string | number) => ({
      message: { id: "steer", role: "user" as const, content: "also do X", timestamp },
      offset: 12,
    });
    const call = { ...tool(12), createdAt: toolStartedIso };
    assert.equal(
      kinds(buildParts("Let me check\n\nDone", [call], {}, [steer(steerTs)])),
      "text,tool,interrupt,text",
      "steer arrived after the tool started",
    );
    const earlier = typeof steerTs === "number" ? steerTs - 10 : String(Number(steerTs) - 10);
    assert.equal(
      kinds(buildParts("Let me check\n\nDone", [call], {}, [steer(earlier)])),
      "text,interrupt,tool,text",
      "steer arrived before the tool started",
    );
  });
}

test("THE BUG: streaming + tool offset ahead of received text → tool deferred, no orphan fragment", () => {
  // Tool fired at offset 12, but only "Let" (3 chars) has streamed in so far.
  // Old behavior clamped the tool to len=3 → [text "Let"][tool] (orphaned token).
  const parts = buildParts("Let", [tool(12)], { streaming: true });
  assert.equal(kinds(parts), "text", "tool must be deferred until text reaches its offset");
  assert.deepEqual(texts(parts), ["Let"]);
});

test("streaming: tool snaps into place once text catches up to its offset", () => {
  const parts = buildParts("Let me check now", [tool(12)], { streaming: true });
  assert.equal(kinds(parts), "text,tool,text");
  assert.deepEqual(texts(parts), ["Let me check", " now"]);
});

test("streaming defers the unreached tool AND all later ones (sorted by offset)", () => {
  // offset 3 reached at a real boundary (len=9), offset 12 not. Place the first,
  // defer the second.
  const parts = buildParts("Hey there", [tool(3, 0), tool(12, 1)], { streaming: true });
  assert.equal(kinds(parts), "text,tool,text", "only the reached tool renders");
  assert.deepEqual(texts(parts), ["Hey", " there"]);
});

test("THE SPLIT: streaming + mid-word offset, word COMPLETE → snaps forward, word stays whole", () => {
  // The screenshot bug: tool offset stamped 3 chars short, inside "running"
  // ("…the run" | "ning app"). The word is fully present in the received text,
  // so the cut snaps forward past "running" — no "runnin" | tool | "g" split.
  const content = "Let me confirm the running app now"; // "running" = [19,26)
  const parts = buildParts(content, [tool(22)], { streaming: true });
  assert.equal(kinds(parts), "text,tool,text");
  assert.equal(texts(parts)[0], "Let me confirm the running");
  assert.ok(!texts(parts)[1].startsWith("g"), "no orphaned 'g' heads the next bubble");
});

test("THE SPLIT: streaming + mid-word offset, word STILL FORMING → tool deferred (no half-word)", () => {
  // Same cut, but the trailing word hasn't finished streaming ("…the runnin").
  // Rather than split "runnin" into its own bubble, defer the tool until the
  // word completes on a later tick.
  const parts = buildParts("Let me confirm the runnin", [tool(22)], { streaming: true });
  assert.equal(kinds(parts), "text", "tool deferred; no mid-word slice");
  assert.deepEqual(texts(parts), ["Let me confirm the runnin"]);
});

test("NO REGRESSION: committed turn with offset beyond (cleaned) text still renders the tool", () => {
  // streaming=false: a finalized turn whose text was trimmed shorter than a
  // stamped offset must NOT drop the tool — it clamps to the end as before.
  const parts = buildParts("short", [tool(999)]);
  assert.equal(kinds(parts), "text,tool");
  assert.deepEqual(texts(parts), ["short"]);
});

test("TASK-957 Caid: restoring 1400 characters releases all four tool cards", () => {
  const text = "x ".repeat(700);
  const calls = [tool(1216, 0), tool(1400, 1), tool(1400, 2), tool(1400, 3)];
  assert.equal(buildParts(text.slice(0, 946), calls, { streaming: true })
    .filter((part) => part.type === "tool").length, 0);
  assert.equal(buildParts(text, calls, { streaming: true })
    .filter((part) => part.type === "tool").length, 4);
});

test("streaming with all offsets already reached behaves identically to committed", () => {
  const calls = [tool(5, 0), tool(10, 1)];
  const content = "12345abcde!!!";
  assert.deepEqual(
    buildParts(content, calls, { streaming: true }),
    buildParts(content, calls),
  );
});

test("orphaned lead-in colon: textOffset one char short → ':' must not head the next segment", () => {
  // The trailing ':' of a lead-in is streamed after the tool_call event, so the
  // persisted textOffset lands at the colon, slicing ":\n\n…" into the head of
  // the next segment. The reconstructed segment must drop the stranded colon.
  // "Let me deploy" is 13 chars; the real boundary is after the ':' at 14, but
  // the stamped offset is 13.
  const parts = buildParts("Let me deploy:\n\nClean diff", [tool(13)]);
  assert.equal(kinds(parts), "text,tool,text");
  assert.deepEqual(texts(parts), ["Let me deploy", "Clean diff"]);
});

test("orphaned word-tail: offset 2+ chars short → lead-in word kept WHOLE, no 'n:'/'e:' orphan", () => {
  // textOffset lands 2-3 chars short, inside "token:"/"site:". The cut snaps
  // forward so the whole word (+ its trailing colon) stays with the tool lead-in
  // — never orphaning "n:" or "e:" into the head of the next segment.
  const parts1 = buildParts("actual code token:\n\nGood result", [tool(16)]);
  assert.equal(kinds(parts1), "text,tool,text");
  assert.match(texts(parts1)[0], /token:$/, "whole word 'token:' kept with the lead-in");
  assert.ok(
    !/^n/.test(texts(parts1)[1].replace(/^\s+/, "")),
    "no orphaned 'n:' heads the next bubble",
  );

  const parts2 = buildParts("production site:\n\nDone", [tool(14)]);
  assert.equal(kinds(parts2), "text,tool,text");
  assert.match(texts(parts2)[0], /site:$/, "whole word 'site:' kept with the lead-in");
  assert.ok(
    !/^e/.test(texts(parts2)[1].replace(/^\s+/, "")),
    "no orphaned 'e:' heads the next bubble",
  );
});

test("heal preserves legitimate colons (shortcodes, inline, callouts) at a clean boundary", () => {
  // When a tool sits at a real boundary, the trailing segment's colons — emoji
  // shortcodes, ':::' callouts, and inline ratios like 3:1 — survive untouched.
  for (const tail of [":smile: hi", "::: note", "(ratio 3:1)"]) {
    const parts = buildParts(`lead${tail}`, [tool(4)]);
    assert.deepEqual(texts(parts), ["lead", tail]);
  }
});

test("concurrent replies use canonical reply links instead of transcript adjacency", () => {
  const quick = tool(1, 1);
  const profile = tool(2, 2);
  const messages = [
    { id: "user-quick", role: "user" },
    { id: "user-profile", role: "user" },
    { id: "assistant-quick", role: "assistant", replyToMessageId: "user-quick" },
    { id: "assistant-profile", role: "assistant", replyToMessageId: "user-profile" },
  ];

  assert.deepEqual(turnToolCalls(messages, 2, {
    "user-quick": [quick],
    "user-profile": [profile],
  }), [quick]);
  assert.deepEqual(turnToolCalls(messages, 3, {
    "user-quick": [quick],
    "user-profile": [profile],
  }), [profile]);
});

test("legacy assistant rows retain adjacency fallback", () => {
  const legacy = tool(1, 1);
  assert.deepEqual(turnToolCalls([
    { id: "user-legacy", role: "user" },
    { id: "assistant-legacy", role: "assistant" },
  ], 1, { "user-legacy": [legacy] }), [legacy]);
});

test("clean-boundary segment keeps a real short 'xxx:' prefix (e.g. 'fix: …')", () => {
  const parts = buildParts("Checking.\nfix: null guard\nnote: done", [tool(10)]);
  assert.equal(kinds(parts), "text,tool,text");
  assert.deepEqual(texts(parts), ["Checking.\n", "fix: null guard\nnote: done"]);
});

test("TASK-3781: compactions sit where they happened, by offset then time among tools", () => {
  const at = (iso: string) => Date.parse(iso) / 1000;
  const marker = (offset: number, startedAt: number, state: "compacting" | "success" = "success") =>
    ({ key: `compaction-${startedAt}`, state, offset, startedAt });
  const calls = [
    { ...tool(12, 0), createdAt: "2026-06-20T00:00:10.000Z" },
    { ...tool(12, 1), createdAt: "2026-06-20T00:00:30.000Z" },
  ];
  const between = marker(12, at("2026-06-20T00:00:20.000Z"));
  assert.equal(kinds(buildParts("Let me check\n\nDone", calls, {}, [], [between])), "text,tool,compaction,tool,text");
  assert.equal(kinds(buildParts("Let me check\n\nDone", [], {}, [], [marker(0, 1), marker(12, 2)])), "compaction,text,compaction,text");
  // Live text lags: a finished one waits for its place, a running one shows now.
  assert.equal(kinds(buildParts("Let", [], { streaming: true }, [], [marker(12, 2)])), "text");
  assert.equal(kinds(buildParts("Let", [], { streaming: true }, [], [marker(12, 2, "compacting")])), "text,compaction");
});
