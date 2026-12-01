# Chat Architecture — Where Does New Code Go?

**Read this before touching anything in `src/app/chat/`.** (TASK-193)

`ChatUI.tsx` is a thin **orchestrator**: it composes hooks, threads their
returns into child props, and renders layout. It must NOT contain business
logic. If your change makes ChatUI.tsx longer, you are probably editing the
wrong file.

## Decision table

| You are adding… | It goes in… |
|---|---|
| History loading, pagination, payload normalization, turn-log→message mapping | `history/` |
| Anything about pending agent turns, turn_complete SSE, abort/stop behavior | `turns/` |
| Tool-call activity fetching, merging, dedup, per-message activity derivation | `activity/` |
| HTTP stream lifecycle, stream→store projection, resume polling | `stream/` |
| Scroll, keyboard inset, viewport/touch behavior | `viewport/` |
| Thread (session) metadata, selection from the URL, sessions API calls | `threads/` |
| A new visual element (bubble, card, popup, button) | A new `.tsx` component at chat root (≤500 lines) |
| A new cross-cutting concern that fits none of the above | A NEW directory with its own `use*.ts` hook — not ChatUI.tsx |

## Rules (enforced by ESLint `max-lines` — error at 500)

1. **ChatUI composes; it never implements.** No `useEffect` with business
   logic, no `fetch` calls, no SSE handlers directly in ChatUI.tsx.
2. **Each hook owns its state.** State and refs live inside the hook that is
   their source of truth. Cross-cluster needs are passed as explicit hook
   parameters — never via shared mutable refs declared at ChatUI scope.
3. **File kinds:** pure logic → `.ts` module · stateful logic → `use*.ts`
   hook · visual chrome → `.tsx` component. Don't mix.
4. **500-line budget per file.** Legacy files carry `TODO(TASK-193)` lint
   exemptions in `eslint.config.mjs`; new files get none. If you hit the
   budget, split by concern — do not ask for an exemption.
5. **No behavior piggy-backing.** Structural refactors land separately from
   behavior changes; a bug found mid-refactor gets its own task/commit.

## Known load-bearing subtleties (do not "simplify")

- `activity/useActivityForMessage` reuses array identities for unchanged
  buckets — this prevents AgentActivityRow re-mount flash during streaming.
- Pending agent turns live in a ref-based Map; every `.set/.delete/.clear`
  must be followed by `bumpPendingTurns()` (ref mutations don't re-render).
- `useEffectEvent` wrappers (turn_complete handler, activity re-keying) exist
  to avoid stale closures over messages/activity. Keep them when moving code.
- `loadOlderMessages` scroll-position preservation and the deep-link anchor
  landing curtain are timing-sensitive; manual smoke after touching them.
- **Latest is history navigation, not just a scroll** (TASK-1187). Floating follow
  and timeline Now share `history/useFollowLatest.ts`: remove only `?message`,
  preserve bot/user/explicit thread, and let history replace the anchored window
  with the authoritative tail before following. `HistoryRequestOwner` revokes
  old window/page/resume writers on replacement or scope navigation. Pagination
  reads current store cursors/rows; forward pages prefer explicit `has_newer`
  over the legacy `has_more` alias. Never activate/reset a session to reach latest.
- **Scroll is owned by ONE controller** — `viewport/useChatScrollLock.ts` is the
  single writer of `scrollTop` (TASK-280). It holds position by an anchored DOM
  pixel (`viewport/scrollAnchor.ts`), not by virtual-row geometry, so it is
  structure-agnostic: interleaved turns, tool density, and card expansion can
  change the layout freely without touching scroll. Rules for anyone editing
  the chat transcript: (1) do NOT add a second `scrollTop` writer or re-enable
  the virtualizer's `shouldAdjustScrollPositionOnItemSizeChange` (it is
  deliberately `() => false`); route any "scroll to X" through the controller.
  (2) Keep `data-msg-id`/stable `data-msg-key` on virtual rows, AND preserve
  `data-scroll-anchor` on answer text/tool content. A row top cannot hold text
  when completion inserts reasoning or replaces the live subtree. Committed
  answer keys must be unique per reply; a source-user alias is only a one-time
  live→committed transfer (see `viewport/SCROLL_LOCK.md`).
  (3) If another mechanism must drive scroll (e.g. the deep-link settle loop),
  wrap it in `setScrollSuspended(true/false)` so the controller stands down.
  The compensation callback is an **instance property**, assigned by
  `configureChatVirtualizer`, not a `useVirtualizer` option. Do not hide an
  invalid option behind a spread/type assertion. The live tail is currently
  outside virtual rows, so native `anchorTo: 'end'` must not be enabled alongside
  the controller. Locked shrink room is based on the current anchor, capped at
  one viewport, and measured against `[data-chat-natural-content]` (never the
  height-inflated wrapper). It must not ratchet historical transcript height.

## Externally initiated turns (TASK-709) — session ownership rules

Any turn NOT started by this browser's own `/api/chat` stream — inter-agent
`bots_send_message`, another browser, CLI, scheduled dispatch — arrives on the
bot-scoped unified SSE and MUST route to the correct thread.

- `turn_start` and `turn_complete` carry a durable `session_id` (TASK-709
  contract; producers in llm-bawt `chat_streaming.py` and
  `background_service.py`). Older producers or the reap path may emit
  `session_id: null` — that falls back to per-bot adoption (backward-compat).
- **`threads/currentDisplayedThread.ts`** — module map of on-screen
  `(bot → session)`, published by a one-line `ChatUI` effect on selection
  change. SSE handlers read it synchronously (they aren't hooks). `null`
  means either "no pane mounted for this bot" or "continuous view", both of
  which collapse to "adopt every event for that bot".
- **`threads/externalTurnRegistry.ts`** — Zustand store of in-flight external
  turns keyed by `(bot, session)`, plus per-thread unread counter. Registered
  on `turn_start` (idempotent on `turn_id`), retired on `turn_complete`.
  Off-screen completions bump `unreadByThread`; `ChatUI` clears the counter
  on thread open.
- **`commitServerOriginatedTurn.handleTurnStart`** always registers thread-
  bound external turns, then gates the user-bubble injection with
  `eventTargetsDisplayedThread` — injects only when the pane is on the
  matching session, on continuous view, or on a legacy `session_id: null`
  event. The bot-scoped `activeTurnsByBot` marker is still set regardless
  (the bot rail is per-bot, not per-session).
- **`useActiveTurnsReconcile`** does two-way SSE-hello reconciliation now:
  the existing "clean stale actives" pass PLUS a new
  `hydrateActiveTurnsForDisplayedThreads` that fetches
  `/v1/turn-logs?bot_id=X&active_only=true` for each mounted pane, filters
  to turns whose `trigger_message_id` belongs to the on-screen session's
  loaded messages, and replays `handleTurnStart` synthetically. The
  data-model reference forbids adding `session_id` to `turn_logs`, so the
  session-membership join happens client-side against already-loaded
  history — no new server endpoint.

### Known limitations (Phase 3 — deferred)

- **Mid-turn thread switch does not project in-flight state.** Nothing
  currently consumes `externalTurnRegistry.getExternalTurns(bot, session)`
  on thread open. If the user switches to a thread that has an in-flight
  external turn, the pane shows nothing until the next `text_delta` or
  `tool_activity` event arrives. Reconnect / page-reload hydrate is
  covered (see `useActiveTurnsReconcile` above); live intra-window switch
  is weaker. Fix requires a ChatUI effect that reads the registry on
  thread activation and replays a synthetic assistant projection from
  the recorded `(startedAt, assistantMessageId, triggerMessageId)`.
- **Split view with the same bot on two threads bypasses reconnect
  hydrate.** `hydrateActiveTurnsForDisplayedThreads` only synthesizes
  when there is exactly one displayed session per bot (F2) — attributing
  a turn's trigger to a specific pane without the message-level session
  join would inject the user bubble into the wrong pane. Common case
  (one thread per bot) is covered.

**Do not:** put session-gating decisions inside `ChatUI.tsx`, add a second
"which thread am I on" map, or persist external-turn state to disk (it's
transient — recon repairs it on reconnect).

## Task ↔ conversation binding (deliberately NOT a chat concern)

Task-to-conversation associations (TASK-700–706) are server-owned. The chat
module does not decide which task a turn belongs to, does not write
`AgentTaskSession` / `AgentTaskTurn` rows, and does not carry task-binding
state in `useChatStore`. Concretely:

- **Ordinary-chat trusted association** happens in llm-bawt
  (`chat_streaming.py` mint site) and the MCP server (`task_association.py`).
  When an agent invokes `tasks_associate_current` (or the
  `associate_current_turn=true` flag on `tasks_update` / `tasks_create`)
  during a claude-code bridge turn, the association is written via a
  bearer-authenticated internal listener on the BawtHub backend. The chat
  UI sends `/api/chat` normally; there is no per-message task-binding UI
  or state to add here.
- **User-driven attach / link / unlink / set-primary** lives on the Task
  detail view (`(app)/(dashboard)/tasks/…`), calling
  `/api/tasks/tasks/:ref/conversation-context*` routes. Also not here.
- **Task-bound chat continuation** — opening a task's linked conversation
  navigates to the chat page with the session preselected. The chat module
  treats that as an ordinary explicit-session load; it doesn't need to
  know a task drove it.

The session-scoping rules in the TASK-709 section above ARE chat concerns —
keep them aligned when session-scoping changes.

Canonical cross-system reference (both stacks + agent-skills):
`agent-skills/agent-system/task-conversation-architecture.md`.

## Composer context usage (TASK-1132)

- `usage/liveTurnUsage.ts` is the shared HTTP/unified-SSE snapshot owner. Reject
  older frames and do not replace a measured snapshot with an estimate/placeholder.
  Newer valid lower measurements are allowed (compaction is not a regression).
- `usage/composerUsage.ts` selects by visible trigger-message membership and
  conversation order, not transient `turnActive`, text visibility, or tool phase.
  A reset receipt is a history barrier; off-screen turns do not bleed into the pill.
- Completion retains a bounded final/partial snapshot until persisted reply usage
  takes precedence. `handleTurnComplete` owns that transition, including recovery;
  `handleSessionReset` invalidates old snapshots. Reconnect hydration recovers
  missing snapshots from active turn logs, but never overwrites an existing live
  snapshot with a checkpoint whose measurement time is unknown. The history-ready
  recovery hook repeats hydration after trigger rows arrive (SSE hello can beat
  history). Do not clear usage
  at tool start or before the completion/history handoff.
- `usage_status=estimated` / `resident_source=session_seed_char_estimate` describes
  restored text, not measured provider input. The face uses `~`; the popup explains
  the estimate rather than displaying synthetic zero cache/output/cost rows.
- Regression coverage: `usage/composerUsage.test.ts` and isolated browser replay
  `scripts/verify_composer_usage.cjs` (real components/handlers, no live DB writes).
