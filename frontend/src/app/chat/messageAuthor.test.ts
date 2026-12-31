import assert from "node:assert/strict";
import test from "node:test";
import { buildColorMap } from "./botColors";

import {
  canonicalMessageAuthor,
  chatAuthorPresentation,
  isMessageAuthorSelf,
  isMessageAuthorOutgoing,
  mergeMessageAuthor,
  messageAuthorFromBotProfile,
  normalizeMessageAuthor,
  refreshMessageAuthorPresentation,
  resolvedAuthorOr,
} from "./messageAuthor";

test("normalizes snake-case presentation and lowercase identity", () => {
  assert.deepEqual(
    normalizeMessageAuthor({
      entity_type: "BOT",
      entity_id: " Snark ",
      status: "legacy",
      display_name: "Snark",
      color: "#0ea5e9",
      avatar: "🔪",
      avatar_render: "data:image/svg+xml,snark",
    }),
    {
      entityType: "bot",
      entityId: "snark",
      status: "legacy",
      displayName: "Snark",
      color: "#0ea5e9",
      avatar: "🔪",
      avatarRender: "data:image/svg+xml,snark",
      presentationResolved: true,
    },
  );
});

test("system authors retain trusted identity without inheriting user or bot privileges", () => {
  const author = normalizeMessageAuthor({
    entity_type: "system",
    entity_id: "approval-continuation:mcp",
    status: "canonical",
    display_name: "System continuation",
    color: "slate",
  });
  assert.equal(author.entityType, "system");
  assert.equal(author.entityId, "approval-continuation:mcp");
  assert.equal(author.status, "canonical");
  assert.equal(author.displayName, "System continuation");
  assert.equal(isMessageAuthorSelf(author, "approval-continuation:mcp"), false);
  assert.equal(isMessageAuthorOutgoing(author, "approval-continuation:mcp", "recipient"), false);
  assert.equal(mergeMessageAuthor(author, canonicalMessageAuthor("bot", "recipient")), author);
});

test("hydrates a selected bot fallback from its profile", () => {
  assert.deepEqual(
    messageAuthorFromBotProfile("snark", {
      slug: "snark",
      name: "Snark",
      color: "cyan",
      avatar: "🔪",
      avatar_render: "data:image/svg+xml,snark",
    }),
    {
      entityType: "bot",
      entityId: "snark",
      status: "canonical",
      displayName: "Snark",
      color: "cyan",
      avatar: "🔪",
      avatarRender: "data:image/svg+xml,snark",
      presentationResolved: true,
    },
  );
});

test("self comparison requires a resolved user identity", () => {
  const operator = normalizeMessageAuthor({
    entity_type: "user",
    entity_id: "operator",
    status: "canonical",
    display_name: "Operator",
  });
  const deletedNick = { ...operator, status: "unknown" as const };
  const snark = normalizeMessageAuthor({
    entity_type: "bot",
    entity_id: "operator",
    status: "canonical",
    display_name: "Not Operator",
  });

  assert.equal(isMessageAuthorSelf(operator, "OPERATOR"), true);
  assert.equal(isMessageAuthorSelf(deletedNick, "operator"), false);
  assert.equal(isMessageAuthorSelf(snark, "operator"), false);
  assert.equal(isMessageAuthorSelf(normalizeMessageAuthor(null), "operator"), false);
});

test("outgoing prompt alignment includes other bot senders but not selected bot or unknown authors", () => {
  const operator = canonicalMessageAuthor("user", "operator");
  const otherUser = canonicalMessageAuthor("user", "someone-else");
  const sender = canonicalMessageAuthor("bot", "gavel");
  const recipient = canonicalMessageAuthor("bot", "nova");

  assert.equal(isMessageAuthorOutgoing(operator, "operator", "nova"), true);
  assert.equal(isMessageAuthorOutgoing(otherUser, "operator", "nova"), false);
  assert.equal(isMessageAuthorOutgoing(sender, "operator", "NOVA"), true);
  assert.equal(isMessageAuthorOutgoing(recipient, "operator", "nova"), false);
  assert.equal(isMessageAuthorOutgoing({ ...sender, status: "unknown" }, "operator", "nova"), false);
  assert.equal(isMessageAuthorOutgoing(normalizeMessageAuthor(null), "operator", "nova"), false);
  assert.equal(isMessageAuthorOutgoing(sender, "operator", ""), false);
  // Alignment does not change authorship/permissions for bot-sent prompts.
  assert.equal(isMessageAuthorSelf(sender, "operator"), false);
});

test("resolved history presentation enriches an optimistic author", () => {
  const optimistic = canonicalMessageAuthor("user", "operator");
  const hydrated = normalizeMessageAuthor({
    entity_type: "user",
    entity_id: "operator",
    status: "canonical",
    display_name: "Sample Operator",
    color: "cyan",
    avatar: "🐶",
  });

  assert.equal(mergeMessageAuthor(optimistic, hydrated), hydrated);
  assert.equal(mergeMessageAuthor(hydrated, optimistic), hydrated);
});

test("selected-bot presentation never replaces a different known author", () => {
  const otherBot = canonicalMessageAuthor("bot", "gavel");
  const selectedBot = normalizeMessageAuthor({
    entity_type: "bot",
    entity_id: "snark",
    status: "canonical",
    display_name: "Snark",
    color: "cyan",
    avatar: "🔪",
  });

  assert.equal(mergeMessageAuthor(otherBot, selectedBot), otherBot);
});

test("explicit unresolved identity never inherits canonical fallback identity", () => {
  const deletedNick = normalizeMessageAuthor({
    entity_type: "user",
    entity_id: "operator",
    status: "unknown",
    display_name: "Deleted participant",
  });
  const selectedBot = normalizeMessageAuthor({
    entity_type: "bot",
    entity_id: "snark",
    status: "canonical",
    display_name: "Snark",
  });

  assert.equal(mergeMessageAuthor(deletedNick, selectedBot), deletedNick);
  assert.equal(mergeMessageAuthor(normalizeMessageAuthor(null), selectedBot)?.status, "unknown");
});

test("resolved unknown presentation can enrich an unresolved unknown", () => {
  const unresolved = normalizeMessageAuthor(null);
  const deleted = normalizeMessageAuthor({
    entity_type: null,
    entity_id: null,
    status: "unknown",
    display_name: "Deleted participant",
    color: "amber",
  });

  assert.equal(mergeMessageAuthor(unresolved, deleted), deleted);
});

test("authoritative profile refresh repaints an already-resolved author", () => {
  const stale = normalizeMessageAuthor({
    entity_type: "user",
    entity_id: "operator",
    status: "canonical",
    display_name: "Operator",
    color: "emerald",
  });
  const fresh = normalizeMessageAuthor({
    entity_type: "user",
    entity_id: "operator",
    status: "canonical",
    display_name: "Operator",
    color: "#0042a9",
  });

  assert.equal(mergeMessageAuthor(stale, fresh), stale);
  assert.equal(refreshMessageAuthorPresentation(stale, fresh), fresh);
  // TASK-3013: an identical resolved presentation keeps the current object.
  assert.equal(refreshMessageAuthorPresentation(fresh, { ...fresh }), fresh);
  assert.equal(refreshMessageAuthorPresentation(stale, canonicalMessageAuthor("user", "operator")), stale);
  assert.equal(
    refreshMessageAuthorPresentation(stale, normalizeMessageAuthor({
      entity_type: "user",
      entity_id: "other",
      color: "rose",
    })),
    stale,
  );
});

test("resolvedAuthorOr paints a known identity's real color on the first frame", () => {
  const resolved = normalizeMessageAuthor({
    entity_type: "user",
    entity_id: "operator",
    display_name: "Operator",
    color: "#012f7b",
  });

  // The whole point: no generic fallback color on the optimistic bubble.
  assert.equal(resolvedAuthorOr("user", "operator", resolved), resolved);
  assert.equal(resolvedAuthorOr("user", "Operator", resolved), resolved);
  assert.equal(canonicalMessageAuthor("user", "operator").presentationResolved, false);
});

test("resolvedAuthorOr refuses a presentation from another identity", () => {
  const other = normalizeMessageAuthor({
    entity_type: "user",
    entity_id: "someone-else",
    display_name: "Someone Else",
    color: "#e11d48",
  });
  const bot = normalizeMessageAuthor({
    entity_type: "bot",
    entity_id: "operator",
    display_name: "Not A User",
    color: "#059669",
  });

  // A stale cache entry mid user-switch must never repaint as the wrong person.
  assert.deepEqual(resolvedAuthorOr("user", "operator", other), canonicalMessageAuthor("user", "operator"));
  assert.deepEqual(resolvedAuthorOr("user", "operator", bot), canonicalMessageAuthor("user", "operator"));
  assert.deepEqual(resolvedAuthorOr("user", "operator", null), canonicalMessageAuthor("user", "operator"));
  assert.deepEqual(
    resolvedAuthorOr("user", "operator", canonicalMessageAuthor("user", "operator")),
    canonicalMessageAuthor("user", "operator"),
  );
  assert.deepEqual(resolvedAuthorOr("user", "  ", other), canonicalMessageAuthor("user", "  "));
});

test("optimistic author chrome waits for its profile and named catalog entry", () => {
  const user = canonicalMessageAuthor("user", "viewer");
  const bot = canonicalMessageAuthor("bot", "reply");
  const viewerAuthor = normalizeMessageAuthor({ entity_type: "user", entity_id: "viewer", color: "tenant-green" });
  const botAuthor = messageAuthorFromBotProfile("reply", { color: "tenant-purple" });
  const pending = { viewerId: "viewer", viewerAuthor: null, viewerPending: true, botPending: true,
    colorMap: buildColorMap([]), paletteReady: false };
  assert.equal(chatAuthorPresentation(user, undefined, { ...pending, paletteReady: true }), null);
  assert.equal(chatAuthorPresentation(bot, bot, { ...pending, paletteReady: true }), null);
  assert.equal(chatAuthorPresentation(user, undefined, { ...pending, viewerAuthor, viewerPending: false }), null);
  assert.equal(chatAuthorPresentation(bot, botAuthor, { ...pending, botPending: false }), null);
  const ready = { ...pending, viewerAuthor, viewerPending: false, botPending: false, paletteReady: true, colorMap: buildColorMap([
    { richName: "tenant-green", label: "Green", hex: "#20a762", sortOrder: 1 },
    { richName: "tenant-purple", label: "Purple", hex: "#9946d1", sortOrder: 2 },
  ]) };
  assert.equal(chatAuthorPresentation(user, undefined, ready)?.palette?.swatchColor, "#20a762");
  assert.equal(chatAuthorPresentation(bot, botAuthor, ready)?.palette?.swatchColor, "#9946d1");
  assert.deepEqual(chatAuthorPresentation(bot, botAuthor, ready), chatAuthorPresentation(botAuthor, botAuthor, ready));
  assert.deepEqual(chatAuthorPresentation(user, undefined, ready), chatAuthorPresentation(viewerAuthor, undefined, ready));
});

test("failed lookups keep affected authors readable without guessing their color", () => {
  const viewer = canonicalMessageAuthor("user", "viewer");
  const bot = canonicalMessageAuthor("bot", "reply");
  const named = normalizeMessageAuthor({ entity_type: "user", entity_id: "viewer", color: "tenant-green" });
  const hex = normalizeMessageAuthor({ entity_type: "user", entity_id: "viewer", color: "#123abc" });
  const state = { viewerId: "viewer", viewerAuthor: null, viewerPending: true, botPending: true,
    colorMap: buildColorMap([]), paletteReady: false };
  assert.deepEqual(chatAuthorPresentation(named, undefined, { ...state, paletteFailed: true }), { author: named, palette: null });
  assert.deepEqual(chatAuthorPresentation(viewer, undefined, { ...state, viewerFailed: true }), { author: viewer, palette: null });
  assert.deepEqual(chatAuthorPresentation(bot, bot, { ...state, botFailed: true }), { author: bot, palette: null });
  assert.equal(chatAuthorPresentation(named, undefined, { ...state, viewerFailed: true }), null);
  assert.equal(chatAuthorPresentation(hex, undefined, { ...state, paletteFailed: true })?.palette?.swatchColor, "#123abc");
});

test("a complete server author is immediate with hex and is not repainted by another profile", () => {
  const incoming = normalizeMessageAuthor({ entity_type: "bot", entity_id: "viewer", color: "#123abc" });
  const fallback = messageAuthorFromBotProfile("reply", { color: "red" });
  const viewer = normalizeMessageAuthor({ entity_type: "user", entity_id: "viewer", color: "green" });
  const state = { viewerId: "viewer", viewerAuthor: viewer, viewerPending: true, botPending: true,
    colorMap: buildColorMap([]), paletteReady: false };
  const ready = chatAuthorPresentation(incoming, fallback, state);
  assert.equal(ready?.author, incoming);
  assert.equal(ready?.palette?.swatchColor, "#123abc");
});

test("a colorless bot's live author uses the stable display color, not slate (TASK-2732)", () => {
  assert.equal(messageAuthorFromBotProfile("sample", { slug: "sample", color: null, display_color: "teal" }).color, "teal");
  assert.equal(messageAuthorFromBotProfile("sample", { slug: "sample", color: "#123456", display_color: "teal" }).color, "#123456");
  assert.equal(messageAuthorFromBotProfile("sample", { slug: "sample", color: "" }).color, "slate");
});

test("TASK-3229: stored identity-less unknown takes a resolved server sender", async () => {
  const { mergeStoredMessageAuthor, unknownMessageAuthor } = await import("./messageAuthor");
  const sender = normalizeMessageAuthor({ entity_type: "bot", entity_id: "sender-bot", display_name: "Sender Bot", color: "slate" });
  assert.equal(mergeStoredMessageAuthor(unknownMessageAuthor(), sender), sender);
  // An unresolved canonical fallback still can't repaint an unknown row.
  const fallback = canonicalMessageAuthor("bot", "selected-bot");
  assert.equal(mergeStoredMessageAuthor(unknownMessageAuthor(), fallback)?.status, "unknown");
  // A known identity is never replaced by a different one.
  const known = normalizeMessageAuthor({ entity_type: "bot", entity_id: "other-bot", display_name: "Other Bot" });
  assert.equal(mergeStoredMessageAuthor(known, sender), known);
});

test("TASK-4791: a stored reply becomes the app's when the server says so, never the other way", async () => {
  const { BAWTHUB_AUTHOR, isBawthubLine, mergeStoredMessageAuthor } = await import("./messageAuthor");
  const bot = normalizeMessageAuthor({ entity_type: "bot", entity_id: "sample", display_name: "Sample" });
  const app = normalizeMessageAuthor({ entity_type: "system", entity_id: "bawthub", display_name: "BawtHub", color: "slate" });
  assert.equal(mergeStoredMessageAuthor(bot, app), app);
  assert.equal(mergeStoredMessageAuthor(app, bot), app);
  assert.equal(mergeStoredMessageAuthor(BAWTHUB_AUTHOR, bot), bot, "a note made here gives way to the saved row");
  assert.equal(mergeStoredMessageAuthor(BAWTHUB_AUTHOR, app), app);
  assert.equal(mergeMessageAuthor(app, bot), app, "the chat's bot never repaints it");
  assert.deepEqual([app, BAWTHUB_AUTHOR, bot].map(isBawthubLine), [true, true, false]);
});
