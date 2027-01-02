# Continuous diff document (TASK-914)

One vertically scrolling document of every changed file in a scope, shared by
chat conversation changes (saved turn snapshots) and the `/repos` workspace
(live Git). Mobile (375px) is the primary target; wider containers add a rail
and split view.

## Module map

| Module | Kind | Owns |
|---|---|---|
| `types.ts` | leaf types | `FileDiffContent` (API-safe; no UI imports) |
| `document.ts` | pure | `DiffDocumentEntry` descriptor, stable ids, totals, grouping, navigator filter, nearest-surviving-anchor |
| `fetchLimiter.ts` | pure | priority queue that caps concurrent content requests (default 4) |
| `useDiffViewPrefs.ts` | hook | wrap / split / font scale prefs (localStorage) + one root-level pinch handler |
| `DiffContentBody.tsx` | component | single-file states: loading, error+retry, binary, no-content, unchanged, truncated, >4k-line opt-in; delegates rendering to `app/diffs/DiffView` |
| `DiffDocumentSection.tsx` | component | one file block: header + lazily mounted body, natural flow (no inner vertical scroll) |
| `useDiffDocumentNavigation.ts` | hook | active section tracking (rAF, no per-pixel renders), sticky-offset jumps, prev/next, anchor preservation across resizes/refreshes |
| `DiffFileNavigator.tsx` | component | searchable repo-grouped file list; `rail` and `sheet` presentations; the Directory tab beside it |
| `DirectoryPane.tsx` | component | the Directory tab: the changed files' repositories on disk, changes marked, whole-repository filter |
| `useDirectoryBrowser.ts` | hook | that tab's state: open folders, following the file being read, the unchanged file on top |
| `FileTree.tsx`, `fileTreeApi.ts` | component, API | the one tree of files on disk, shared with the Files page |
| `FolderCrumbs.tsx` | component | a file's folders as links into the Directory tab |
| `ContinuousDiffViewer.tsx` | component | the only vertical scroll owner; global header, sticky current-file bar, View menu, Files sheet/rail |
| `DiffDocumentModal.tsx` | shell | portal, edge-to-edge sheet on narrow screens, focus trap, Escape layering, focus return, body scroll lock |

Source adapters live with their source:

- chat: `app/chat/changedFiles/diffDocument.ts` — `ChangedFileEntry[]` → entries whose
  content handle reads `/api/chat/proxy/v1/turn-changed-files/:turnId/content`
  (immutable, `staleTime: Infinity`). Labelled **Saved turn snapshot**.
- workspace: `app/(app)/(dashboard)/repos/workspace/diffDocument.ts` — ordered unique
  keys from the clicked tree group (or `projection.visibleFileKeys` for a bare
  lens/deep link) → entries reading `/api/repos/:id/diff`. A task/turn file
  opens only its originating group; repository clicks stay in that repository.
  Labelled **Live working tree** / **Live staged** / **Live untracked**.

## Identity rules

- Snapshot id: `snapshot` + turn + repo_key + path + snapshot_version.
- Workspace id: `workspace` + repoId + staged + path (same as `repoFileIdentityKey`).
- Ids are opaque; never derived from labels or bare paths. Saved-again
  files drive cache invalidation, never the anchor id.
- Query keys: snapshots `["turn-file-diff", turnId, repoKey, path]`; workspace
  `["repos", repoId, "diff", path, staged]` — disjoint prefixes, so sources,
  repositories and staged sides never share cache entries.

## Loading

- All descriptors render immediately (headers + estimated-height placeholders).
- A body mounts (and its query enables) once its section nears the viewport
  (IntersectionObserver, ±1.5 viewports) or is a jump target. Mounted bodies stay
  mounted so expanded-context state survives.
- Every content request passes through the shared limiter (max 4 in flight; jump
  targets get priority). Aborted/obsolete requests leave the queue.
- A jump lands on the estimate, then re-aligns while the target measures, until
  the reader scrolls on their own.
- Live workspace: a pushed update names the files saved again, and only their
  diff queries are invalidated (count-neutral edits included). No timer.
  Refreshes keep the reading anchor (section id + offset); removed sections fall
  back to the next surviving section, else the previous.

## Wireframes

375px, chat "View changes" (edge-to-edge sheet):

```
┌───────────────────────────────────┐ ← safe-area-top
│ ✕  Conversation changes   [Files]⋯│  global header (44px targets)
│    12 files · +340 −88            │
├───────────────────────────────────┤
│ ‹  3/12 ChatUI.tsx  bawthub     › │  sticky current-file bar
├───────────────────────────────────┤
│ ChatUI.tsx                  M     │  section header (not sticky)
│ frontend/src/app/chat/ChatUI.tsx  │  full path, wraps
│ bawthub · Saved turn snapshot     │
│ +12 −4                            │
│ ┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄┄ │
│  Show 40 unchanged lines          │
│ − const a = 1;                    │  unified + wrapped
│ + const a = 2;                    │
│ ───────────────────────────────── │  subtle separator
│ Next file header…                 │
└───────────────────────────────────┘ ← safe-area-bottom
```

Files sheet (bottom sheet, 375px):

```
┌───────────────────────────────────┐
│ Files (12)                     ✕  │
│ [🔍 Filter files…            ⌫]   │
│ BAWTHUB · 9                       │
│ ▌ChatUI.tsx      3/12   +12 −4    │  active highlighted
│   frontend/src/app/chat           │
│ LLM-BAWT · 3                      │
│   …                               │
│ (No files match "x" · Clear)      │  empty state
└───────────────────────────────────┘
```

View menu: Wrap lines · Unified / Split (disabled below ~900px container) ·
Text A− / A+ / Reset.

Desktop /repos: existing rail (Grouped/FileList) on the left driven by the
document's active section; the document replaces the single-file pane. On mobile,
`Files` returns to the existing searchable, actionable tree rather than opening
a duplicate flat navigator; the chat modal still owns its searchable sheet.
Chat on wide screens shows the shared navigator as a collapsible left rail.

Section states: loading skeleton · error + Retry (file-local) · binary ·
no content captured · no content changes · truncated banner · large diff
(>4,000 changed lines) opt-in button.

## Folders on disk (TASK-5077)

An entry with `disk` (repository id + path inside it) has clickable folders, in
the list and in its header. They open the Directory tab at that folder; hosts
with their own rail get the Files sheet. Entries without `disk` (scratch files,
repositories that aren't tracked) keep plain paths, and with none at all there
is no tab.

- The tree reads the tracked checkout as it is now; +/− come from the document.
  A changed file jumps to its diff. An unchanged one opens over the document,
  which stays mounted and inert underneath, so Back returns to the same line.
- The tree follows the file being read. It stops while the reader works in the
  tree and resumes when they touch the document again.
- A deleted file or folder isn't in the tree, so a row above it says so.
- Listing and search are `/api/repos/:id/files/tree` and `/files/search`
  (first 500 matches; files Git ignores are listed but not searched).

## Read-only full files (TASK-947)

Every shared section header opens `FullFileAction` in place. The underlying
document, route, scroll and expanded context remain mounted. `FullFileViewer`
owns loading/rendering for both the Files pane and `FullFileModal`; neither
depends on Repos navigation or conversation state.

`fullFileSource.ts` is the single source/version contract:

- Files: current filesystem bytes inside the existing `REPOS_ROOT` mount.
- Working-tree/untracked diff: a fresh bounded current-file read, explicitly
  labelled not historical. Clean files work; removed files report unavailable.
- Staged diff: full index-side bytes from the existing diff content provider.
- Saved turn or task commit: that provider's captured/full historical side,
  never today's disk or reconstruction from hunks.
- Renamed file: destination/after side. Deleted file: explicitly labelled
  before-deletion side (index for an unstaged deletion, HEAD for staged).
- Missing capture, binary, inaccessible or missing file: an explicit state.
  Truncated captures remain partial, even when their available bytes are empty.

`DiffOverlay` extracts the existing document modal shell. It and its menus sit on
the shared overlay stack, so Escape and phone Back close the top one; focus
returns to the invoking action. Reference-counted scroll locking survives nested
and out-of-order closes.

Files tree reads one directory page at a time, including hidden/ignored entries.
Symlinks are visible but not expandable. Responses cap at 500 entries and expose
the next offset; offsets above 100,000 are refused and a final limit warning is
visible. Current-file reads cap at 1,000,000 bytes plus one sentinel byte, reject
nonregular/final-symlink targets, and retain lexical/canonical root containment.
The viewer renders numbered text in explicit 1,000-line batches. HTML is escaped,
not executed; the existing curated code highlighter is reused.
