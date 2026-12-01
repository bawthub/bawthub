# Meaningful, cheap UI motion

Motion signals a change or work actually running; it is not an idle decoration.
Keep the status text/icon/count accessible without animation. Do not animate the
opacity of readable labels, avatars or an entire interactive control.

| State | Outline/tint token | Motion |
| --- | --- | --- |
| idle | `--color-slate-400` | Static |
| busy (live activity) | `--color-emerald-400` | Compositor-only loop allowed |
| attention (approval/unread) | `--color-amber-400` | Finite entry, then static |
| error | `--color-red-400` | Finite entry, then static |
| offline | `--color-slate-500` | Static |

These are semantic defaults, not a replacement for an existing action's color:
Stop remains red; relay keeps its amber rim and bot palette. Color is never the
only state signal.

## Primitives and layer rules

- `.motion-breathe` paints a static shadow on `::after`, then animates only its
  opacity. Set `--motion-shadow` and optionally `--motion-duration`. The owner
  must have a positioning context; an absolutely positioned owner stays absolute.
  No content/labels belong on the decorative pseudo-element.
- `useMotionVisibility<T>()` is a React 19 cleanup ref for a conditional motion
  surface. `observeMotionVisibility(element)` supports an existing callback ref.
  Both wait for intersection and pause the surface, descendants and pseudo-
  elements while offscreen, document-hidden or reduced-motion is enabled.
- `useStateChangePulse<T>(key)` returns a ref for a 240 ms, opacity-only finite
  entry. A changed key restarts it; ordinary rerenders do not. Hidden, offscreen
  and reduced-motion entries are suppressed, not queued for replay on return.
- Keep decoration off a backdrop-filtered surface where possible. Stop uses a
  stable nearly opaque fill without its own blur; relay keeps the shared cool
  glass fill/blur on a static sibling behind the motion, not its ancestor.
  Do not introduce an opacity loop inside a blurred nav capsule; keep its
  existing transform-only SVG wiggle, count badge and accessible name.
- Use `will-change` only on the tiny animated layer; release it while paused.
  Infinite keyframes may change only transform/opacity (including custom-property
  indirection: animating a gradient angle still paints). Loading spinners and
  skeletons are allowed during real loading, not persistent attention.

## Verification contract

`frontend/src/lib/motionContract.test.ts` inventories all authored CSS files and
rejects non-compositor properties in looping keyframes and infinite persistent-
state CSS selectors. It includes negative fixtures for shadow, filter, backdrop
filter, backgrounds, border radius and animated custom properties. This is a
source guard, not a browser performance measurement or a complete TSX-state
classifier. Hook tests cover pausing, finite replay and listener cleanup.

Check phone and desktop, reduced motion, hidden document, offscreen and terminal
states. Verify the actual painted layer and keyframes in a browser, not just the
presence of a class name. Headless renderer-main-thread measurements are a
software-path diagnostic; they do not establish GPU cost, smoothness or battery
use on a real device.

## Current animation audit

Inventory taken before this change. Counts are declarations/source occurrences,
not rendered instances. Disabled comments, generated/vendor CSS and tests are
not active animations. Historical counts on the task are not today's inventory.

- 21 active authored CSS infinite declarations: 12 in `globals.css`, nine
  hover-only in `home-clock.css`; four further declarations are commented out.
- 60 exact pulse/ping/bounce utility uses in 39 TSX files outside `BawtHub.tsx`:
  41 pulse, nine ping, ten bounce. Five more in excluded `BawtHub.tsx`.
- Three explicit infinite animations outside CSS: splash, anchor loading curtain
  and freshness icon. The table below distinguishes source audit from fixes.

### CSS declarations

Paths below are relative to `frontend/src/app/`.

| Location / selector | Class | Properties; disposition |
| --- | --- | --- |
| `globals.css` Stop | convert-to-cheap | Animated shadow + own backdrop blur replaced by `.motion-breathe` decoration; red control stays static |
| `globals.css` relay rim | convert-to-cheap / finite | Gradient angle custom property replaced by static gradient + opacity; only sending/working loop, queued/terminal static |
| `globals.css` relay working badge | convert-to-cheap | Animated shadow/scale replaced by prepainted shadow's opacity; finite entry pop retained |
| `globals.css` relay sending arrows | transient-OK | Translate only, sending phase only; visibility owner added |
| `globals.css` busy Chat nav SVG | transient-OK | Transform wiggle preserved; visibility owner added, reduced-motion gate retained |
| `globals.css` `.animate-blob`, `.animate-glow-pulse`, `.animate-shimmer` (3) | convert-to-cheap | Unused utilities removed rather than retain paint-property loops |
| `globals.css` `.reasoning-speech-dot` | transient-OK | Translate/opacity, reduced-motion override; currently unused |
| `globals.css` `.animate-thought-dot`, `.animate-float` (2) | transient-OK | Compositor-only, currently unused; do not activate for idle decoration |
| `globals.css` `.animate-blink` | mixed | Streaming cursors in `chat/AssistantTurn.tsx`, `lib/ChatBubble.tsx`: transient-OK. Failed pip in `chat/BotAvatar.tsx`: convert-to-finite follow-up |
| `(app)/(dashboard)/home-clock.css` nine hover emoji selectors | transient-OK | Transform-only, hover + no-preference gated; stops on hover exit |

Four commented loops remain disabled: aura-breathe, aura-flicker-idle, spine-glow
and pulse-subtle. Do not restore them without a real live-activity owner and
measurement. `GenerationStatus.tsx` and `BawtHub.tsx` still reference the disabled
pulse-subtle class; that is not a currently running animation.

### Pulse / ping / bounce utilities

Paths relative to `frontend/src/app/`, unless prefixed `lib/`. Numeric counts
are source occurrences. Loading/live-activity entries are compositor-friendly
by property, but this alone does not prove cheap composition under every blur
ancestor. Utility visibility/reduced-motion coverage is not app-wide yet.

| Files / group | Count | Classification |
| --- | ---: | --- |
| `chat/StatusActionsPopover.tsx` connection dots | 2 pulse | convert-to-finite; fixed using `useStateChangePulse` |
| `(app)/(dashboard)/tools/memory/page.tsx` search icon | 1 bounce | convert-to-finite follow-up: nonempty query is not loading |
| `(app)/(dashboard)/studio/_components/PromptBar.tsx` | 1 pulse | mixed follow-up: disabled covers submitting **and** waiting for confirmation |
| `(app)/(dashboard)/tasks/loading.tsx` | 2 pulse | transient-OK, loading skeletons |
| `(app)/(dashboard)/tasks/_components/AllTasksMobileList.tsx` | 7 pulse | transient-OK, loading skeletons |
| `(app)/(dashboard)/tasks/_components/TaskFocusList.tsx` | 1 pulse | transient-OK, pending order |
| `(app)/(dashboard)/tools/loading.tsx`, `tools/_components/LoadingState.tsx` | 4 pulse | transient-OK, loading skeletons |
| `(app)/(dashboard)/tools/bot-tags/_components/TagEditDialog.tsx` | 1 pulse | transient-OK, loading instructions |
| `(app)/(dashboard)/tools/bots/_components/BotRosterStrip.tsx` | 1 pulse | transient-OK, loading roster |
| `(app)/(dashboard)/tools/settings/system/health/HealthSection.tsx` | 2 pulse | transient-OK, loading checks |
| `diffs/DiffContentBody.tsx` | 3 pulse | transient-OK, reduced-motion guarded skeletons |
| `auth/SignInScreens.tsx`, `setup/FirstRunGate.tsx` | 2 pulse | transient-OK, loading |
| `spotlight/SearchResults.tsx` | 1 pulse | transient-OK, motion-safe search skeleton |
| `(app)/(dashboard)/repos/RepoScanProgress.tsx` | 1 pulse | transient-OK, scan progress |
| `AppMainNav.tsx` voice | 1 ping | transient-OK, ongoing call |
| `(app)/(dashboard)/tasks/_components/{BotDispatchPanel,AllTasksGrid,TaskDataGrid}.tsx` | 3 ping | transient-OK, live bot |
| `(app)/(dashboard)/tasks/_components/TaskRow.tsx`, `tasks/projects/page.tsx` | 3 ping | mixed follow-up: status/active-task count is not necessarily a live turn |
| `(app)/(dashboard)/tasks/projects/BotStatusStrip.tsx` | 1 pulse | transient-OK, streaming |
| `(app)/(dashboard)/tools/settings/automation/page.tsx` | 1 pulse | transient-OK, running |
| `(app)/(dashboard)/tools/tts/TtsPlayground.tsx` | 1 pulse | transient-OK, rendering (maps to five bars) |
| `(app)/(dashboard)/studio/_components/{GenerationCard,MediaLightbox}.tsx` | 2 pulse | transient-OK, rerun request |
| `chat/BotChip.tsx` | 1 pulse | transient-OK, in-turn |
| `chat/CompactAssistantTurn.tsx` | 2 pulse | transient-OK, reduced-motion guarded streaming |
| `chat/BotAvatar.tsx` | 1 pulse | transient-OK, busy pip; failed branch uses blink (CSS table) |
| `chat/AssistantTurn.tsx` | 3 bounce | transient-OK, typing |
| `chat/ReasoningLane.tsx` | 3 bounce | transient-OK, reduced-motion guarded reasoning |
| `chat/MessageList.tsx` | 3 bounce | transient-OK, older-history loading |
| `chat/ToolCallStatus.tsx` | 1 ping | transient-OK, motion-safe pending tool |
| `chat/agentDock/FloatingAgentPill.tsx` | 1 ping | transient-OK, active batch; unmounts at zero |
| `dictation/DictationStatusIcon.tsx` | 1 pulse | transient-OK, recording/listening |
| `tools/botModelDrag.tsx` | 1 pulse | transient-OK, move in progress |
| `chat/{AssistantFooter,UserMessage}.tsx` | 2 pulse | transient-OK, confirmations expire after 3 s |

Additional explicit loops: `frontend/index.html` splash and
`chat/history/AnchorLandingCurtain.tsx` are transient transform-only loading
spinners (curtain has a 4 s safety limit).
`(app)/(dashboard)/tools/_components/FreshnessIndicator.tsx` spins while data is
fresh: convert-to-finite/static follow-up, not active refresh.

Excluded source inventory: `BawtHub.tsx` has one ping (active call) and four
pulses (connection loading, captured speech, speaking, listening). Live2D/
classifier and notification persistence are unchanged. The bell's existing
finite approval-arrival animation remains unchanged.

This bounded implementation repairs the active Stop/relay paint loops and
connection-state pulse, preserves restored nav motion, and supplies shared
primitives/guards. The table's explicit follow-ups are not represented as fixed.
Audit entries do not authorize unrelated component or behavior rewrites.
