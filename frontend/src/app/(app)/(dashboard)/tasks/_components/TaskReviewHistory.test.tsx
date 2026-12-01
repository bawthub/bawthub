import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { TaskReview } from "@/app/tasks/api";
import TaskReviewHistory, { ReviewEntry, reviewToggleLabel } from "./TaskReviewHistory";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { getPalette } from "@/lib/botColorUtils";

const review: TaskReview = {
  id: "review-1", taskId: "task-1", actorType: "bot", actorId: "snark",
  stage: "DESIGN", verdict: "APPROVE_WITH_CHANGES", body: "Check the resolver first.",
  targetRevision: "rev 4", source: "IMPORTED", sourceNote: "Imported from response after provenance check",
  createdAt: "2026-10-17T21:12:26.223Z",
};

test("shows imported reviewer identity, verdict, stage, revision, date and source caveat", () => {
  const html = renderToStaticMarkup(<ReviewEntry review={review} />);
  assert.match(html, /snark/);
  assert.match(html, /Approved with changes/);
  assert.match(html, /Design/);
  assert.match(html, /rev 4/);
  assert.match(html, /Imported from response after provenance check/);
  assert.match(html, /Check the resolver first/);
  assert.match(html, /dateTime="2026-10-17T21:12:26.223Z"/);
  assert.doesNotMatch(html, /loopy/);
});

test("closed tasks show the total review count but mount no review bodies until expanded", () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  client.setQueryData(["task-review-availability"], { ready: true, canWrite: false });
  client.setQueryData(["task-reviews", "task-1"], {
    pages: [{ reviews: [review], total: 31, nextCursor: "older" }], pageParams: [""],
  });
  try {
    const html = renderToStaticMarkup(<QueryClientProvider client={client}>
      <TaskReviewHistory taskId="task-1" description={null} closedTask />
    </QueryClientProvider>);
    assert.match(html, /Reviews: 31/);
    assert.match(html, /aria-expanded="false"/);
    assert.doesNotMatch(html, /<article|Check the resolver first|Add review comment/);
    assert.equal(client.getQueryData<{ pages: { reviews: TaskReview[] }[] }>(["task-reviews", "task-1"])?.pages[0].reviews[0].body, review.body);
  } finally {
    client.clear();
  }
});

test("separates a new implementer review from the historical design review", () => {
  const next: TaskReview = {
    ...review, id: "review-2", actorId: "gavel", stage: "IMPLEMENTATION",
    verdict: "REQUEST_CHANGES", source: "DIRECT", sourceNote: null,
    targetRevision: null, body: "Fix the tests.",
  };
  const html = renderToStaticMarkup(<><ReviewEntry review={review} /><ReviewEntry review={next} /></>);
  assert.match(html, /snark/);
  assert.match(html, /gavel/);
  assert.match(html, /Changes requested/);
  assert.match(html, /Implementation/);
  assert.equal((html.match(/<article/g) ?? []).length, 2);
});

test("TASK-1249: shows recorded models and the cross-provider flag only for a signed turn", () => {
  const recorded: TaskReview = {
    ...review, source: "DIRECT", sourceNote: null, provenance: "signed_turn",
    reviewerModel: "model-r@path-r", reviewerProvider: "vendor-r",
    requesterBotId: "author-bot", requesterModel: "model-a@path-a",
    authorModel: "model-a@path-a", authorProvider: "vendor-a", crossProvider: true,
  };
  const html = renderToStaticMarkup(<ReviewEntry review={recorded} />);
  assert.match(html, /Reviewer model/);
  assert.match(html, /model-r@path-r \(vendor-r\)/);
  assert.match(html, /author-bot · model-a@path-a/);
  assert.match(html, /Cross-provider/);

  const unproved = renderToStaticMarkup(<ReviewEntry review={{ ...recorded, authorModel: null, authorProvider: null, crossProvider: null }} />);
  assert.doesNotMatch(unproved, /Author model|unresolved/, "an unresolved author is left out (TASK-1616 F4)");
  assert.match(unproved, /Reviewer model/);

  const nothingResolved = renderToStaticMarkup(<ReviewEntry review={{ ...recorded, reviewerModel: null, requesterBotId: null, authorModel: null, crossProvider: null }} />);
  assert.doesNotMatch(nothingResolved, /<dl|unresolved|Model not recorded/);
  assert.doesNotMatch(unproved, /Cross-provider|Same provider/);

  const unsigned = renderToStaticMarkup(<ReviewEntry review={{ ...recorded, provenance: "unsigned" }} />);
  assert.match(unsigned, /Model not recorded \(unsigned review\)/);
  assert.doesNotMatch(unsigned, /model-r@path-r/);

  const legacy = renderToStaticMarkup(<ReviewEntry review={review} />);
  assert.match(legacy, /Model not recorded</);
  assert.doesNotMatch(legacy, /Reviewer model|unsigned review/);
});

test("TASK-1615: groups findings by severity with text labels and counts; older reviews render unchanged", () => {
  const finding = { file: null, line: null, failureScenario: null };
  const withFindings: TaskReview = {
    ...review, source: "DIRECT", sourceNote: null, verdict: "REQUEST_CHANGES",
    findings: [
      { ...finding, id: "f3", ordinal: 3, severity: "NIT", title: "Rename helper", detail: "Optional." },
      { ...finding, id: "f1", ordinal: 1, severity: "BLOCKER", title: "Lost update", detail: "Hold the lock.", file: "server/a.ts", line: 12, failureScenario: "two writers -> one lost" },
      { ...finding, id: "f2", ordinal: 2, severity: "BLOCKER", title: "Missing test", detail: "Add a regression test.", failureScenario: "the fix can regress silently" },
    ],
  };
  const html = renderToStaticMarkup(<ReviewEntry review={withFindings} />);
  assert.match(html, /Blockers <span[^>]*>· 2/);
  assert.match(html, /Nit <span[^>]*>· 1/);
  assert.ok(html.indexOf("Blockers") < html.indexOf("Rename helper"), "Blockers lead");
  assert.match(html, /server\/a\.ts:12/);
  assert.match(html, /Failure scenario: <\/span>two writers -&gt; one lost/);
  assert.match(html, /<details/, "detail is collapsed behind a disclosure");

  const plain = renderToStaticMarkup(<ReviewEntry review={review} />);
  assert.doesNotMatch(plain, /Review findings/);
  assert.equal(plain, renderToStaticMarkup(<ReviewEntry review={{ ...review, findings: [] }} />));
});

test("a bot reviewer from the catalog shows as a bot chip; others fall back to the id (TASK-1616 F4)", () => {
  const palette = getPalette({}, "sky");
  // BotAvatar reads the query client, so the chip needs one.
  const client = new QueryClient();
  const bot = renderToStaticMarkup(
    <QueryClientProvider client={client}>
      <ReviewEntry review={{ ...review, actorId: "snark" }} actorBot={{ name: "Snark", avatar: null, palette }} />
    </QueryClientProvider>,
  );
  client.clear();
  assert.match(bot, /Snark/);
  assert.match(bot, /title="snark"/);
  assert.doesNotMatch(bot, /\(bot\)/);

  const unknownBot = renderToStaticMarkup(<ReviewEntry review={{ ...review, actorId: "retired-bot" }} />);
  assert.match(unknownBot, /retired-bot/);
  assert.doesNotMatch(unknownBot, /\(bot\)/);

  const person = renderToStaticMarkup(<ReviewEntry review={{ ...review, actorType: "user", actorId: "operator" }} />);
  assert.match(person, /operator<\/span><span[^>]*>\(user\)/);
});

test("the expand toggle names only the reviews it reveals (TASK-1616 F4 review)", () => {
  assert.equal(reviewToggleLabel(20, 34, true), "Show 20 of 34 reviews", "a partial first page does not promise all 34");
  assert.equal(reviewToggleLabel(34, 34, false), "Show all 34 reviews");
  assert.equal(reviewToggleLabel(3, 3, false), "Show all 3 reviews");
  // A review recorded after the first page was counted never shows a smaller total.
  assert.equal(reviewToggleLabel(5, 4, false), "Show all 5 reviews");
});

test("TASK-1615 slice 2: round chip leads, the r2 names what it rechecks, resolutions read as text", () => {
  const base = { file: null, line: null, failureScenario: "two writers -> one lost" };
  const r1: TaskReview = {
    ...review, id: "r1", source: "DIRECT", sourceNote: null, verdict: "REQUEST_CHANGES",
    round: 1, rechecksReviewId: null, signedVia: "INTERNAL_SIGNED",
    findings: [
      { ...base, id: "f1", ordinal: 1, severity: "BLOCKER", title: "Lost update", detail: "Hold the lock.",
        resolution: "FIXED", resolutionRevision: "abc1234def", resolvedByReviewId: "r2", resolvedByActorId: "codex" },
      { ...base, id: "f2", ordinal: 2, severity: "BLOCKER", title: "Misread", detail: "Lock is held.",
        resolution: "WITHDRAWN", resolutionNote: "misread the lock", resolvedByActorType: "bot", resolvedByActorId: "codex" },
      { ...base, failureScenario: null, id: "f3", ordinal: 3, severity: "NIT", title: "Rename", detail: "Optional.",
        resolution: "DEFERRED", resolutionTaskId: "t9", resolutionTask: { shortId: "TASK-9" }, resolvedByActorId: "byte" },
      { ...base, failureScenario: null, id: "f4", ordinal: 4, severity: "QUESTION", title: "Why", detail: "?", resolution: "OPEN" },
    ],
  };
  const html = renderToStaticMarkup(<ReviewEntry review={r1} />);
  assert.ok(html.indexOf(">r1<") < html.indexOf("snark"), "the round chip comes before the actor");
  assert.match(html, /Fixed in <code[^>]*>abc1234<\/code><span[^>]*>by r2/);
  assert.match(html, /Withdrawn<span[^>]*>by codex/);
  assert.match(html, /Deferred .*data-task-tag[^>]*>TASK-9<\/span><span[^>]*>by byte/);
  assert.match(html, />Open</);
  assert.match(html, /Resolution note: <\/span>misread the lock/);
  assert.equal((html.match(/min-h-11/g) ?? []).length, 4, "every finding summary is a 44px target");
  assert.doesNotMatch(html, /rechecks r1|Unsigned review/);

  const r2 = renderToStaticMarkup(<ReviewEntry review={{ ...review, id: "r2", verdict: "APPROVE", round: 2, rechecksReviewId: "r1", signedVia: "INTERNAL_SIGNED" }} />);
  assert.ok(r2.indexOf(">r2<") < r2.indexOf("snark"));
  assert.ok(r2.indexOf("Design") < r2.indexOf("rechecks r1"), "rechecks r1 follows the stage");

  const comment = renderToStaticMarkup(<ReviewEntry review={{ ...review, verdict: "COMMENT", round: null }} />);
  assert.doesNotMatch(comment, /title="Review round/);
  // Rows from before the columns existed show neither a chip nor a badge.
  const legacyFinding = renderToStaticMarkup(<ReviewEntry review={{ ...r1, round: undefined, findings: [{ ...r1.findings![3], resolution: undefined }] }} />);
  assert.doesNotMatch(legacyFinding, /title="Review round|>Open</);
});

test("a scoped Blocker remains visibly open with its follow-up and coordinator receipt", () => {
  const html = renderToStaticMarkup(<ReviewEntry review={{ ...review, findings: [{
    id: "f1", ordinal: 1, severity: "BLOCKER", title: "Separate fix", detail: "Still an open defect.",
    file: null, line: null, failureScenario: "Existing defect", resolution: "OPEN",
    deferral: {
      disposition: "DEFERRED_TO_TASK", findingId: "f1", task: "TASK-999999", taskId: "t2", taskShortId: "TASK-999999",
      scopeStep: "s1", scopeStepTitle: "Coordinator scope decision", scopeStepOutput: "{}",
      scopeStepNote: "Repair in the separate follow-up", actorType: "bot", actorId: "coordinator-fixture",
      deferredByReviewId: "r2", deferredAt: "2026-11-15T00:00:00Z",
    },
  }] }} />);
  assert.match(html, /Open.*deferred to/);
  assert.match(html, /data-task-tag[^>]*>TASK-999999/);
  assert.match(html, /Coordinator scope decision/);
  assert.match(html, /coordinator-fixture/);
  assert.match(html, /Repair in the separate follow-up/);
  assert.doesNotMatch(html, /Fixed in|Withdrawn/);
});

test("catalog FIXED badges identify the operation, version and digest without mislabeling a commit", () => {
  const ref = `ops-catalog:Bawthub.Foo_bar-1@v3#sha256:${"ab".repeat(32)}`;
  const entry: TaskReview = { ...review, findings: [{
    id: "catalog-fix", ordinal: 1, severity: "SHOULD_FIX", title: "Catalog revision", detail: "Updated",
    file: null, line: null, failureScenario: null, resolution: "FIXED", resolutionRevision: ref,
  }] };
  const html = renderToStaticMarkup(<ReviewEntry review={entry} />);
  assert.match(html, /Fixed in ops catalog/);
  assert.match(html, /Bawthub.Foo_bar-1/);
  assert.match(html, /v3/);
  assert.match(html, /abababa/);
  assert.match(html, /title="ops-catalog:Bawthub.Foo_bar-1@v3#sha256:/);
  assert.doesNotMatch(html, /Fixed in <code[^>]*>ops-cat/);
});

test("TASK-1615 slice 2: an unsigned review with Blockers says recheck can't resolve them", () => {
  const blocker = { id: "f1", ordinal: 1, severity: "BLOCKER" as const, title: "Lost update", detail: "Hold the lock.", file: null, line: null, failureScenario: "x" };
  const unsigned: TaskReview = { ...review, source: "DIRECT", sourceNote: null, verdict: "REQUEST_CHANGES", round: 1, signedVia: null, findings: [blocker] };
  assert.match(renderToStaticMarkup(<ReviewEntry review={unsigned} />), /Unsigned review: Blockers can&#x27;t be resolved by recheck\./);
  assert.doesNotMatch(renderToStaticMarkup(<ReviewEntry review={{ ...unsigned, signedVia: "INTERNAL_SIGNED" }} />), /Unsigned review/);
  assert.doesNotMatch(renderToStaticMarkup(<ReviewEntry review={{ ...unsigned, findings: [{ ...blocker, severity: "NIT" }] }} />), /Unsigned review/);
});
