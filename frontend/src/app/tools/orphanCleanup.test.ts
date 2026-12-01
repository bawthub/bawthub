import assert from "node:assert/strict";
import test from "node:test";

import { formatOrphanExecutionNotice, isOrphanHaltReceipt, parseOrphanExecution, parseOrphanPreview } from "./api";

const preview = {
  dry_run: true,
  manifest: {
    sha256: "a".repeat(64),
    counts: { proposed: 1, held: 1, nonempty: 1 },
    content: { children: [
      { child: '"public"."messages_p_orphan"', storage_id: "orphan", row_count: 1,
        disposition: "proposed", action: "truncate-then-drop-RESTRICT" },
    ] },
  },
};

test("legacy or malformed dry-run responses cannot enable cleanup", () => {
  for (const value of [null, {}, { orphaned_bot_ids: ["orphan"], dropped_tables: ["messages_p_orphan"] },
    { ...preview, manifest: { ...preview.manifest, sha256: "bad" } },
    { ...preview, manifest: { ...preview.manifest, content: {} } }]) {
    assert.throws(() => parseOrphanPreview(value), /digest-bound partition manifest/);
  }
  assert.equal(parseOrphanPreview(preview).manifest.counts.nonempty, 1);
});

const journal = "/app/.logs/orphan-partitions/receipt.jsonl";

test("execution distinguishes DB state from journal state", () => {
  const partial = {
    dry_run: false, status: "partial", committed_count: 1, journal,
    journal_incomplete: false, journal_error: null,
    outcomes: [
      { child: "messages_p_empty", status: "committed", row_count: 0 },
      { child: "messages_p_orphan", status: "halted", error: "count drift" },
    ],
    failed_child: "messages_p_orphan", error: "count drift",
  };
  const parsed = parseOrphanExecution(partial);
  assert.ok(isOrphanHaltReceipt(parsed));
  assert.equal(parsed.committed_count, 1);
  assert.match(formatOrphanExecutionNotice(parsed).message, /Failed at messages_p_orphan/);

  const early = parseOrphanExecution({ ...partial, status: "partial", journal_incomplete: true,
    journal_error: "ENOSPC", outcomes: partial.outcomes.slice(0, 1), failed_child: undefined });
  assert.match(formatOrphanExecutionNotice(early).message, /Journal incomplete: ENOSPC/);
  assert.doesNotMatch(formatOrphanExecutionNotice(early).message, /Failed at/);

  const completed = parseOrphanExecution({ ...partial, status: "completed", committed_count: 2,
    journal_incomplete: true, journal_error: "EIO on close", failed_child: undefined,
    outcomes: [partial.outcomes[0], { child: "messages_p_orphan", status: "committed", row_count: 0 }] });
  assert.ok(isOrphanHaltReceipt(completed));
  const notice = formatOrphanExecutionNotice(completed);
  assert.equal(notice.tone, "error");
  assert.match(notice.message, /Cleanup completed: 2 partitions committed/);
  assert.match(notice.message, /Journal incomplete: EIO on close/);
  assert.doesNotMatch(notice.message, /failed at|undefined/i);

  const ambiguous = parseOrphanExecution({ ...partial, status: "unknown", committed_count: 0,
    outcomes: [{ child: "messages_p_empty", status: "unknown", error: "COMMIT reply lost" }],
    failed_child: "messages_p_empty" });
  assert.equal(ambiguous.status, "unknown");
  assert.throws(() => parseOrphanExecution({ ...completed, failed_child: "messages_p_orphan" }), /outcome is unknown/);
  assert.throws(() => parseOrphanExecution({ ...completed,
    outcomes: [completed.outcomes?.[0], completed.outcomes?.[0]] }), /outcome is unknown/);
  assert.throws(() => parseOrphanExecution({ dry_run: false, dropped_tables: [] }), /outcome is unknown/);
});

test("normal completion is not mistaken for a halt", () => {
  const result = parseOrphanExecution({ ...preview, dry_run: false, status: "completed",
    committed_count: 1, journal, journal_incomplete: false, journal_error: null,
    outcomes: [{ child: "messages_p_orphan", status: "committed", row_count: 1 }] });
  assert.equal(isOrphanHaltReceipt(result), false);
  assert.equal(formatOrphanExecutionNotice(result).tone, "success");
});
