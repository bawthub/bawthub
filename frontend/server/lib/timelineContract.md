# TASK-985 timeline scope and budget

The composed timeline is a read for `(resolved userId, botId, optional sessionId,
viewer IANA timezone, [fromUtc, toUtc))`. Local-day endpoints are converted to
UTC at the two local midnights independently (DST can make a day 23/25 hours).
The default is exactly seven local calendar days, even when quiet. Wider
explicit recent presets (30d/90d) may reach back to seven active days. The
seven-day UI preset uses the exact custom backend mode until (and after) the
backend's seven-day default is activated, so an older live process cannot
silently extend it. Persisted v1 30d values migrate once to 7d; v1 could not
distinguish the old default from an explicit 30d choice. A custom window is exact. Windows
beyond the fixed segment horizon are rejected rather than partially rendered;
“All” initially shows coarsened overview and requires explicit zoom/continuation.

Only messages whose session row has the exact `(botId, userId)` belong to this
read. Null-user sessions, orphaned messages, and sessionless legacy rows are
excluded, not assigned by author text or guessed from the current viewer. They
remain available through legacy history and need an explicit ownership migration
before appearing in this scoped view. The same owner predicate guards index,
prompts, canonical-anchor lookup and the jump window. Foreign/nonexistent
sessions and anchors are indistinguishable to callers. The authenticated proxy
identity wins over a dev-only selected-user hint; all query keys carry userId.

The BawtHub-owned response contains bounded day/segment records, task dictionary,
exact turn anchors, session-only links, and explicit coverage/overflow metadata.
A linkedAt timestamp never positions an anchor: only llm-bawt's message timestamp
does. Multiple task IDs per turn are retained. Missing/deleted anchors are
unavailable, never redirected to the first message in a session.

Normal bounded request budget: 1 browser request, 1 llm-bawt index call and at
most 1 llm-bawt batch-anchor call; <=8 SQL statements total including ORM
relations. Association query is by the *owned session IDs in the index*, not
one query per segment/task. Hard limits: 90 local days per segment request,
2,000 task-session/turn associations per response, 2,000 anchor IDs per batch;
limit+1 detection returns a visible overflow error, never silent truncation or
an automatic page-drain loop. Detail is one bounded, cancellable browser request.
No raw prompts, descriptions, tool logs or task responses enter the base index.

## Stored activity briefs (TASK-971 slice 3)

Each indexed day carries a small `summary_count`: safe stored excerpts associated
with that day's active owned conversations, not the number of complete daily
recaps. No prose or extra per-day calls enter the index. Summary-only changes
participate in the shared index revision.

An explicit **Open activity brief** action uses the same cancellable detail
endpoint as a settled conversation card, with an optional session and required
day. Calendar hover reads counts/titles already in memory, never the network.
The single upstream prompt/detail call opts into at most eight stored excerpts,
each capped at 1,200 characters. No summarizer, model resolution or inference is
invoked. Current task badges and exact linked turns reuse the index dictionary;
task status is explicitly current, not a historical completion claim.

Summary prose is returned only when its single-source provenance matches the
owned conversation and every recorded source message still resolves to that
same owned bot/session. Missing, malformed, mixed-owner and deleted-source sets
fail closed as unavailable. This intentionally favors missing excerpts over
exposing a historically mis-stamped summary. Source ID sets are bounded at2,000.
Known source extents wholly contained in the selected day/clock intersection
are labeled **Day-source excerpt**, never “complete daily summary”. Wider
extents and unknown source dates are labeled **Conversation summary**, with
explicit wider/unknown coverage. Creation time never establishes a covered day.
Source links jump to the source conversation's first in-range message, not a
guessed removed source message.

The shared detail key includes account, bot, conversation/day, timezone, UTC
bounds and the summary/history/task revision. Fresh reopen dedupes; a reopened
detail older than60seconds revalidates. Existing coalesced write/turn/visibility
signals invalidate both index and detail. No per-day timers or polling are
added. A summary created remotely while the browser remains continuously open
is seen on the next detail reopen/revalidation or return-to-tab signal.

Backend index statements: normal4, sparse wider-preset fallback6, all-month
overview1. With the existing association3 and optional anchor1, normal composed
requests stay at8; sparse wider-preset fallback can reach10 (a recorded budget
limitation; exact7d does not use that fallback). Statement count is constant
across sessions/links, not N+1. Enabled detail is2 backend reads, no task reads.

## Verification receipt (2026-10-06, dev)

- Default exact seven days (Sep 30–Oct 6 ET): 7 active days, 14 task refs,
  22,738 decoded / **5,200 transferred gzip bytes** before the final backend
  restart. The dev browser showed the `7d` chip and one
  `mode=custom&from_date=2026-09-30&to_date=2026-10-06` request (browser locale
  UTC). After the approved app restart (ops job
  `f41522a84bb64edc9217439b771ad2cd`, succeeded, healthy), the backend's
  default without dates also returned Sep 30–Oct 6 ET, exactly seven days.
- Snark's explicit **30-day preset benchmark** (Sep 7–Oct 6 ET): 28 active days,
  60 distinct task refs; one browser index GET, then one detail GET on settled
  dwell. A second matching pane and a warm cache reopen fetch zero extra indexes
  in the TanStack query test. A nonexistent owner returns an empty index; a
  foreign-owner jump to an existing anchor returns 404. After restart, both
  older and newer `/v1/history` continuation for that nonexistent owner returned
  zero rows; owned continuation returned 15 rows in both directions.
- Live 30-day composition after restart: **91,134 decoded JSON bytes, 23,831
  transferred gzip bytes**, with `Content-Encoding: gzip` and
  `Vary: Accept-Encoding` (below 30 KB actual transferred). Prior run measured
  90,358 / 23,416; task associations grew in between.
- SQLAlchemy `before_cursor_execute` on the real backend index: 3 statements;
  batched anchors: 1. Prisma `pg.Client.prototype.query` counting the real
  association method: 3 statements for 10 and 106 session IDs (including the
  task relation). **7 total**, versus the <=8 budget; 2 backend calls. The
  composition fixture also held 2 calls and 1 association invocation at 10
  and 1,000 links. No claim of 1,000 persisted links in the live DB. Read-only
  `EXPLAIN` on Snark's partition shows the date-range aggregate using
  `messages_p_snark_timestamp_idx` plus `idx_sessions_bot_user_active` to join
  owned sessions; the anchor lookup uses `messages_p_snark_pkey` and
  `sessions_pkey`. These are plans, not `EXPLAIN ANALYZE` execution timings.
- Thirty warm HTTP samples after restart (discarding the first), milliseconds:
  base index p50/p95 **14.80/15.52**, indexed around **26.13/28.81**,
  composed dev request **28.66/30.41** (max 30.77). Earlier composed samples
  included one 4,046.76-ms outlier; the new sample did not reproduce it, but
  thirty fast samples cannot rule out an intermittent stall. HTTP timing includes
  network and JSON transport, not a pure server-side span.
- Focused checks: 98 backend tests (14 marked integration deselected), 24
  frontend tests, client/server TypeScript and focused lint pass. Whole changed-
  file lint also flags `ChatUI.tsx`'s 545-line pre-existing max-lines error:
  linting the committed HEAD produces the same error; this task adds no lines.
  No protected bots were queried.
