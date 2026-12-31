# Chat reader lock contract (TASK-968)

A green `mode === locked` test does **not** prove the reader's text stayed put.
Assert the visible content's bounding rectangle across completion, not just
`scrollTop` or the lock icon. Correct anchor compensation may change scrollTop.

## Why the fixes kept recurring

TASK-248 unified follow decisions; TASK-280 centralized position correction;
TASK-309 bounded streaming height; TASK-576 addressed shrink clamping and message
identity; TASK-876 stopped clamp-induced unlocks; TASK-886 bounded retained room
and disabled TanStack's competing correction on the actual instance.
Those fixes remain load-bearing. They did not cover text moving *inside* a row,
the live answer's different DOM subtree, lost card-local state, or history's
unfinished scope setup on a live-stream remount.

## Invariants

- `useChatScrollLock` owns automatic scroll writes. TanStack size compensation
  stays disabled. Explicit deep-link/prompt navigation suspends this owner and
  cancels queued follows.
- `AssistantTurn` marks answer text **below** any inserted reasoning with
  `data-scroll-anchor`. Tool cards use stable SDK/call identity, not mutable
  activity-bucket keys. Capture a visible content block; fall back to a row.
- Committed answer keys are unique per assistant message, even when continuation
  turns share one user prompt. `data-scroll-anchor-alias` permits a one-time
  live→committed transfer. Match the captured content; never choose an arbitrary
  first candidate when aliases are ambiguous. After transfer use the unique key.
- Retain `data-msg-id` and stable `data-msg-key` on virtual rows for legacy
  anchoring/navigation. The live reply occupies its prompt-owned keyed row in
  normal flow, then becomes a measured absolute row on commit (TASK-1922),
  preserving mounted tool/disclosure identity. Native end-following stays off.
- Observe **natural content**, not only a wrapper inflated by min-height.
  Rebind when history mounts/replaces that child. Same-height subtree mutations
  still require correction: ResizeObserver alone cannot detect them.
- A real wheel/touch gesture can change `scrollTop` in the same event as stream
  growth changes `scrollHeight`. Re-anchor when movement matches the gesture
  direction; do not re-anchor on terminal shrink/clamp. Keep touch direction
  through the momentum window so its final position becomes the held anchor.
- With messages queued below the running reply (TASK-4824), "the bottom" a
  follower rests at is the end of that reply plus a short strip of queue
  (`followedEnd.ts`): the first two messages, folded (one in a chat shorter than
  395px), and "Show N more". What that button opens is always past the end. A strip
  made tall by an attachment or an opened message shows up to half the pane.
  Room only the navigation bar adds under the last message is never part of that
  end, or the bar would move the line that decides whether it shows. A queued
  message whose turn has begun still counts as queue until its reply shows
  something, so starting moves nothing (TASK-4269). While the reader edits a queued
  message or is in a call, that sits below the queue and the true bottom wins.
  A send that failed isn't queue (TASK-4423): the followed end includes it, so
  its Retry shows whole, and only what waits below it counts as strip.
- Past the followed end the reader is in the queue: locked, held by the first
  queued message in view, with no history bar because this isn't history. The
  foot of the queue is no different: nothing follows it. Up into the reply is
  history again; Latest and a send go to the end of the reply. Once the queue is
  empty and they are at the end of what is left, new content follows. Whether they
  are is noted as the queue goes (`queueWentAround`), since a reply can grow past
  them before their gesture ends (TASK-4800). A reader who was at its foot is at the
  end however tall the reply first shows (TASK-4929).
- When the held message leaves the queue, whichever moved less holds next: that
  message if its own turn began (it stays where it waited), otherwise the queued
  message below it (`anchorAfterQueueChange`). A message sent into the running
  reply must never take the reader up there with it.
- A queued message the reader opened and scrolled past the followed end is the locked
  anchor, not the reply text still in view above it (TASK-4283): that reply is
  growing, and holding it would push the opened message off screen.
- The 100px bottom threshold is re-follow stickiness only. A verified move up
  (>2px off the true bottom, stable viewport, no current downward gesture) locks
  even inside it. Leaving the bottom needs reader input (wheel, key, touch or a
  press in the scrollbar gutter); a move with none is layout and never detaches
  a following reader (TASK-2687: turn completion did). The one exception is the
  browser's own jump, such as Find on Page (TASK-3903): up by a third of the pane
  or more, with content and pane the same size, and not found while correcting
  for changed content. A tool
  shrink can clamp the scroll position to the new bottom, but not away from it.
- An older page landing above the reader is the one correction that never waits
  out a gesture (TASK-4734): the tap on "Load older messages" usually follows a
  swipe. `restoreLockedAnchor(true)` moves by what was inserted, in the commit that
  inserts it, and keeps the same message as the anchor, not a new unmeasured row.
- Corrections wait out a gesture, so a row first measured while the reader scrolls
  up moves the page by its estimate's error (TASK-4762). `knownRowHeights.ts` keeps
  that from happening: measured heights are remembered per bot, width and row, and put
  back when the chat is reopened with its messages still loaded. An older page
  (10 rows) fits in the overscan (16), so it is measured on arrival. Do not fix a shift there by writing scrollTop mid-gesture.
- iOS momentum can outlast any intent window. Controller writes are tracked by
  value, and automatic pins check for pending reader movement before writing
  again. Neither a queued pin nor a coalesced scroll event can consume that move.
- The reply text fold uses its action button as the locked anchor. It does not
  hide the tool rows and resets the streaming height floor deliberately.
- Opening or closing a tool card at the latest keeps following (TASK-4483): the
  card shows whole above the composer and no history bar appears. A running card
  always works that way. A finished one is held at its header only when following
  its own growth would push that header off the top, or when it is closed from
  under its stuck header (`openedToolCard.ts`). In history the tapped header holds.
- StreamingHeightLock owns one stable natural-size child containing *all* of
  its children, including optional upstream banners. Never measure a banner as
  if it were the answer.
- Preserve manually expanded tool state at pane scope across terminal remounts;
  changing bulk density resets overrides. Tool entrance animations may fade,
  but must not translate/scale reader geometry outside the resize lifecycle.
- Min density previews pending tools only after one continuous second, without
  changing stored density or manual overrides. Completion, interruption, unmount
  or a new call cancels the delayed reveal so fast calls never flash open.
  Compact cards anchor to their persistent header, never
  transient preview blocks that disappear on completion; expanded cards retain
  content-block anchoring. Do not animate the preview's height.
- Adopting live store state completes history scope setup. Stream completion is
  not a new navigation; same-scope reconciliation must respect the lock even if
  history has not previously loaded. Requested scope and backend filter fallback
  are different concepts.
- A locked pane holds a retention lease. Normal message-count decay cannot evict
  the reader's loaded rows during completion. Separate panes own separate leases;
  follow/unmount releases them and normal decay resumes on a later store update.
- Follow room (TASK-1101, TASK-1867): while following a live turn (`useTurnActive`, plus
  a 2s grace for committed tool cards settling), measured **automatic tool-card
  shrink in any density/renderer** reserves room, capped at half a viewport;
  growth fills it before the view moves. Full stays Full. The same stable
  `tool:` node must retain its expansion policy (density + explicit override),
  with no failure. Responsive width-only reflow is not eligible; automatic
  expansion/status transitions may also change grid width. Manual card/disclosure/
  wrap actions forget only that card's baseline and pending budget before layout;
  density/override changes also invalidate provenance. Removed/remounted cards,
  unrelated text/reasoning and virtual-row corrections never create credit.
  Preserve existing room's amount, not an absolute old bottom. Mixed resizes
  reserve only the eligible tool portion. Per-card pending credit survives a
  streaming wrapper's delayed settle and the absolute row's next virtualizer
  measurement, bounded by their actual remaining size gaps (`data-virtual-size`
  is measurement input, never another floor/writer). A stale normal-flow row
  estimate cannot retain credit. Parallel grid cards and nested Agent/Workflow shells cannot double-count it.
  The promise is relative to the row anchor nearest the viewport top, so content
  removed above it never becomes room. Outside a live turn, room drains but is
  never created. Non-forced follows (completion, focus, typing) keep it; leaving a
  lock, suspension, or a vanished anchor drops it. Bot switches explicitly reset
  the controller before paint (TASK-1112): discard retained room, anchors, gestures,
  deferred correction, and the old bot's live-turn grace; start following at the
  natural bottom even when cached rows reuse keys/geometry. Late history still
  follows; explicit deep-link suspension remains authoritative. `contentFloor.ts`
  is the single transcript min-height writer for both modes — do not add another
  floor or timing/scroll owner.
- Size changes above the view (TASK-3962): a live reply is one tall row, so the row
  anchor alone cannot tell a fold far above the screen from one in it. Each hold
  records which cards and thoughts were fully above the viewport; their later size
  change comes off `scrollTop` and never creates, fills or restarts room.
  `releaseHeightAbove` first drops the streaming wrapper's height floor by the same
  amount, or the gap shows at the bottom until that floor settles. In Auto a read
  thought waits for `whenAboveView`: fully above the viewport, and no scroll gesture
  running (corrections stand down during one). In view it stays open, with no timer.
- Follow-room settlement (TASK-1211): after **1.5s of tool quiet**, reserved room
  gently drains even when the turn has ended and nothing else renders. New tool
  identities, tool height/expansion changes, or newly reserved room restart that
  pause; ordinary text updates and repeated measurements do not. Descent starts
  at rest and accelerates at 420px/s² all the way to the floor (gravity), without
  braking, bounce or overshoot. Growth still consumes room first.
  `followRoomSettlement.ts` owns timing only;
  each wake re-enters the existing scroll controller, which resolves current
  geometry, reduces the existing floor, pins, and records the reduced promise.
  Follow floors retain fractional pixels: rounding up replenishes that progress
  and can repeatedly restart the quiet timer. Locked-floor rounding is unchanged.
  Do not add a CSS height transition, transform the transcript, or create a
  second scroll writer: the scroll range and bottom pin must move together.
  Gestures defer settlement through the controller's shared momentum retry;
  a following pane without retained room schedules no retry. Locked readers
  never settle. `settleFollowRoom` shares the measured resolve→advance→floor
  pipeline between production and geometry tests.
  Lock capture, floor release, suspension, bot navigation and unmount cancel
  pending wakes. Frame time is capped to prevent background-tab catch-up jumps.
  Reduced motion retains the quiet delay but clears room without animation.
- Natural content must contain its own margins (`NATURAL_CONTENT_STYLE`,
  `display: flow-root`). Rows are margin-spaced before an empty end sentinel,
  so the last row's margin collapses out of an unfloored wrapper but not a
  floored one. Uncontained, every floor on/off moved the transcript by that
  margin: room creation dropped it 12px (8px mobile), and landing overshot and
  popped back up. Fixtures that render `[data-chat-natural-content]` use the same style.
- Tool-only terminal turns still need a committed render host. A failed tool
  history refresh is not evidence that existing tools should be deleted.

## Repeatable checks

On echo, from `~/dev/bawthub/frontend`:

```sh
pnpm exec tsc --noEmit --pretty false
pnpm exec tsx --test src/app/chat/viewport/*.test.ts \
  src/app/chat/toolCardExpansion.test.ts src/app/chat/useChatStore.dedupe.test.ts \
  src/app/chat/stream/terminalStreamCleanup.test.ts \
  src/app/chat/stream/buildAssistantCommitPatch.test.ts \
  src/app/chat/inFlightGrace.test.ts
```

Then run the same rules in headless Chrome. It mounts production React hooks,
AssistantTurn/tool cards, TanStack Virtual, actual ResizeObserver, and browser
scroll clamping on fixture data, and never touches a backend:

```sh
node scripts/browser-checks/run.mjs            # every check, or name some
```

It runs at a desktop and a phone browser width, since container width alone does
not activate mobile media queries. The handoff tests
sample the commit and 12 subsequent animation frames (≤1px permitted), not only
the settled result. They cover reasoning insertion, expanded tools, shrink,
resize, queued follows, navigation suspension, wheel intent, return-to-bottom,
late natural-content mounting, shared-trigger identity, and history cache states.

Native iOS touch inertia/keyboard behavior still needs an on-device check;
Chromium at phone width is not Safari. While a real gesture/momentum window is
active, the controller deliberately defers positional correction to avoid
cancelling native momentum; it must retain locked mode and correct after expiry.
Removing/replacing the actual text being read is not something a pixel anchor
can make invisible. Keep renderer content/identity preservation in this contract.
