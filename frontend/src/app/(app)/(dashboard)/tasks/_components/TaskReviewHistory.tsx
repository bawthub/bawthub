import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { RichMarkdown } from "@/lib/MarkdownRenderer";
import { agentsApi, type TaskReview, type TaskReviewStage } from "@/app/tasks/api";
import { descriptionReviewRevision } from "@/app/tasks/reviewRevision";
import { randomUuid } from "@/lib/randomUuid";
import { BotChip } from "@/app/chat/BotChip";
import { useBotColors } from "@/app/chat/useBotColors";
import { getPalette, type BotColorPalette } from "@/lib/botColorUtils";
import { useBots } from "@/lib/useBots";
import { ReviewFindings } from "./ReviewFindings";
import TaskHistoryDisclosure from "./TaskHistoryDisclosure";

const verdictLabels: Record<TaskReview["verdict"], string> = {
  APPROVE: "Approved",
  APPROVE_WITH_CHANGES: "Approved with changes",
  REQUEST_CHANGES: "Changes requested",
  COMMENT: "Comment",
};

const crossProviderLabels = { true: "Cross-provider", false: "Same provider" } as const;

/** Recorded runtime models (TASK-1249). Only a signed turn is trusted; the heading is never parsed. */
function ReviewModels({ review }: { review: TaskReview }) {
  if (!review.provenance) {
    // Written before provenance existed, or by a path that records none.
    return <p className="mt-1 text-caption text-white/50">Model not recorded</p>;
  }
  if (review.provenance !== "signed_turn") {
    return <p className="mt-1 text-caption text-white/50">Model not recorded (unsigned review)</p>;
  }
  const model = (value: string, provider: string | null | undefined) =>
    `${value}${provider ? ` (${provider})` : ""}`;
  // Unresolved values are left out rather than shown as "unresolved" on every
  // review (TASK-1616 F4); the cross-provider check needs both, so it is
  // absent then too.
  if (!review.reviewerModel && !review.requesterBotId && !review.authorModel && review.crossProvider == null) return null;
  return (
    <dl className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-caption text-white/60">
      {review.reviewerModel && (
        <div className="flex gap-1"><dt className="text-white/50">Reviewer model</dt><dd className="break-all text-white/75">{model(review.reviewerModel, review.reviewerProvider)}</dd></div>
      )}
      {review.requesterBotId && (
        <div className="flex gap-1"><dt className="text-white/50">Requested by</dt><dd className="break-all text-white/75">{review.requesterBotId}{review.requesterModel ? ` · ${review.requesterModel}` : ""}</dd></div>
      )}
      {review.authorModel && (
        <div className="flex gap-1"><dt className="text-white/50">Author model</dt><dd className="break-all text-white/75">{model(review.authorModel, review.authorProvider)}</dd></div>
      )}
      {review.crossProvider != null && (
        <div className="flex gap-1"><dt className="sr-only">Provider check</dt><dd className={review.crossProvider ? "text-emerald-200" : "text-amber-200"}>{crossProviderLabels[`${review.crossProvider}`]}</dd></div>
      )}
    </dl>
  );
}

/**
 * TASK-1615 slice 2: only a review written through the signed-turn bot route
 * can be rechecked, so an unsigned review's Blockers stay open for good.
 */
function unrecheckableBlockers(review: TaskReview): boolean {
  return review.rechecksReviewId == null && review.signedVia !== "INTERNAL_SIGNED" &&
    !!review.findings?.some((finding) => finding.severity === "BLOCKER");
}

/** A bot reviewer's display identity, resolved by the caller from the bot catalog. */
export interface ReviewActorBot {
  name: string;
  avatar: string | null;
  palette: BotColorPalette;
}

export function ReviewEntry({ review, actorBot }: { review: TaskReview; actorBot?: ReviewActorBot | null }) {
  return (
    <article className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-white/75">
        {review.round != null && (
          <span title={`Review round ${review.round}`} className="inline-flex h-5 shrink-0 items-center rounded-md border border-white/15 px-1.5 font-mono text-caption font-semibold text-white/80">r{review.round}</span>
        )}
        {review.actorType === "bot" && actorBot ? (
          <BotChip name={actorBot.name} palette={actorBot.palette} avatar={actorBot.avatar ?? undefined} size="xs" title={review.actorId} />
        ) : (
          <>
            <span className="font-semibold text-white/90">{review.actorId}</span>
            {review.actorType !== "bot" && <span className="text-white/50">({review.actorType})</span>}
          </>
        )}
        <span className="text-amber-200">{verdictLabels[review.verdict]}</span>
        <span className="text-white/50">· {review.stage === "DESIGN" ? "Design" : "Implementation"}</span>
        {review.rechecksReviewId && <span className="text-white/50">· rechecks r1</span>}
        <time className="text-white/50 sm:ml-auto" dateTime={review.createdAt}>
          {new Date(review.createdAt).toLocaleString()}
        </time>
      </div>
      {review.targetRevision && <p className="mt-1 break-all text-caption text-white/55">Revision: {review.targetRevision}</p>}
      <ReviewModels review={review} />
      {review.source === "IMPORTED" && <p className="mt-1 text-caption text-amber-200/80">Imported review{review.sourceNote ? ` — ${review.sourceNote}` : ""}</p>}
      {unrecheckableBlockers(review) && (
        <p className="mt-1 text-caption text-amber-200/80">Unsigned review: Blockers can't be resolved by recheck.</p>
      )}
      <ReviewFindings findings={review.findings} />
      <RichMarkdown content={review.body} htmlCards="compact" className="markdown-body chat-markdown chat-compact mt-2 break-words text-label leading-relaxed text-white/85" />
    </article>
  );
}

/**
 * The collapsed toggle's label. It names what expanding shows: every review
 * once all pages are loaded, otherwise the loaded ones out of the total, with
 * "Load older reviews" fetching the rest (TASK-1616 F4 review).
 */
export function reviewToggleLabel(loaded: number, total: number, hasMore: boolean): string {
  const count = Math.max(loaded, total);
  return hasMore && loaded < count ? `Show ${loaded} of ${count} reviews` : `Show all ${count} reviews`;
}

/** Task-owned review chronology, independent of assignee and current task status. */
export default function TaskReviewHistory({ taskId, description, editable = false, closedTask = false }: { taskId: string; description: string | null; editable?: boolean; closedTask?: boolean }) {
  const queryClient = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState("");
  const [stage, setStage] = useState<TaskReviewStage>("DESIGN");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const retryRef = useRef<{ text: string; stage: TaskReviewStage; key: string; targetRevision?: string } | null>(null);
  const availability = useQuery({ queryKey: ["task-review-availability"], queryFn: agentsApi.getTaskReviewAvailability, staleTime: 15_000 });
  const reviewsQuery = useInfiniteQuery({
    enabled: availability.data?.ready === true,
    queryKey: ["task-reviews", taskId],
    queryFn: ({ pageParam }) => agentsApi.listTaskReviews(taskId, pageParam),
    initialPageParam: "" as string,
    getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
  });
  const reviews = reviewsQuery.data?.pages.flatMap((page) => page.reviews) ?? [];
  const visible = expanded || closedTask ? reviews : reviews.slice(0, 1);
  // The newest page's count is the freshest.
  const total = reviewsQuery.data?.pages[0]?.total ?? reviews.length;
  const { bots } = useBots();
  const colorMap = useBotColors();
  const actorBotFor = (review: TaskReview): ReviewActorBot | null => {
    if (review.actorType !== "bot") return null;
    const record = bots.find((bot) => bot.slug === review.actorId);
    return record ? { name: record.name, avatar: record.avatar ?? null, palette: getPalette(colorMap, record.color) } : null;
  };

  async function saveComment() {
    const text = draft.trim();
    if (!text) { setError("Write a review comment first."); return; }
    setSaving(true);
    setError(null);
    try {
      const pending = retryRef.current?.text === text && retryRef.current.stage === stage
        ? retryRef.current
        : { text, stage, key: randomUuid(), targetRevision: await descriptionReviewRevision(description) };
      retryRef.current = pending;
      await agentsApi.appendTaskReview(taskId, {
        stage, verdict: "COMMENT", body: text, targetRevision: pending.targetRevision, idempotencyKey: pending.key,
      });
      await queryClient.invalidateQueries({ queryKey: ["task-reviews", taskId] });
      retryRef.current = null;
      setDraft("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save review");
    } finally {
      setSaving(false);
    }
  }

  const content = (
    <section aria-label="Review history" className="space-y-2">
      <h4 className="text-caption font-semibold uppercase tracking-[0.14em] text-white/55">
        Review history{total > 0 && <span className="normal-case tracking-normal text-white/50"> · {total} review{total === 1 ? "" : "s"}</span>}
      </h4>
      {availability.isPending ? <p className="text-caption text-white/55">Checking review history…</p> :
        availability.isError ? <div role="alert" className="text-caption text-red-300">Review availability unknown. <button type="button" onClick={() => void availability.refetch()} className="underline focus-visible:ring-2 focus-visible:ring-white/70">Retry</button></div> :
        !availability.data?.ready ? <p className="text-caption text-white/55">Review history awaits schema setup; existing task actions remain available.</p> :
        reviewsQuery.isPending ? <p className="text-caption text-white/55">Loading reviews…</p> :
        reviewsQuery.isError ? <div role="alert" className="text-caption text-red-300">Reviews unavailable. <button type="button" onClick={() => void reviewsQuery.refetch()} className="underline focus-visible:ring-2 focus-visible:ring-white/70">Retry</button></div> :
        reviews.length === 0 ? <p className="text-caption text-white/50">No recorded reviews yet. Older task responses are not automatically classified as reviews.</p> : (
          <>
            <div className="space-y-2">{visible.map((review) => <ReviewEntry key={review.id} review={review} actorBot={actorBotFor(review)} />)}</div>
            {!closedTask && (reviews.length > 1 || reviewsQuery.hasNextPage) && (
              <button type="button" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)} className="min-h-11 rounded-lg px-3 text-caption text-blue-200 hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300/70">
                {expanded ? "Show latest only" : reviewToggleLabel(reviews.length, total, reviewsQuery.hasNextPage)}
              </button>
            )}
            {(expanded || closedTask) && reviewsQuery.hasNextPage && (
              <button type="button" disabled={reviewsQuery.isFetchingNextPage} onClick={() => void reviewsQuery.fetchNextPage()} className="ml-2 min-h-11 rounded-lg px-3 text-caption text-blue-200 hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-blue-300/70 disabled:opacity-50">
                {reviewsQuery.isFetchingNextPage ? "Loading…" : "Load older reviews"}
              </button>
            )}
          </>
        )}
      {editable && availability.data?.ready && !availability.data.canWrite && (
        <p className="text-caption text-white/55">Review comments can be added from a signed-in reviewer session, not this one.</p>
      )}
      {editable && availability.data?.canWrite && (
        <div className="space-y-2 rounded-xl border border-white/10 bg-white/[0.02] p-3">
          <label htmlFor={`task-review-stage-${taskId}`} className="block text-caption font-medium text-white/75">Review stage</label>
          <select id={`task-review-stage-${taskId}`} value={stage} onChange={(event) => setStage(event.target.value as TaskReviewStage)} className="min-h-11 rounded-lg border border-white/20 bg-slate-900 px-2 text-body text-white/90 focus-visible:ring-2 focus-visible:ring-blue-300/70">
            <option value="DESIGN">Design</option><option value="IMPLEMENTATION">Implementation</option>
          </select>
          <label htmlFor={`task-review-text-${taskId}`} className="block text-caption font-medium text-white/75">Add review comment</label>
          <textarea id={`task-review-text-${taskId}`} value={draft} onChange={(event) => setDraft(event.target.value)} className="block min-h-24 w-full rounded-lg border border-white/20 bg-slate-900/70 p-2 text-reading text-white/90 focus-visible:ring-2 focus-visible:ring-blue-300/70" placeholder="Leave a task-owned review note…" />
          {error && <p role="alert" className="text-caption text-red-300">{error}</p>}
          <button type="button" disabled={saving || !draft.trim()} onClick={() => void saveComment()} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-blue-400/30 bg-blue-500/15 px-3 text-body text-blue-100 focus-visible:ring-2 focus-visible:ring-blue-300/70 disabled:opacity-50">
            {saving && <Loader2 className="h-4 w-4 animate-spin" />} Save review comment
          </button>
        </div>
      )}
    </section>
  );
  // Fetch the first page for the count, but do not mount review bodies/editors
  // until the user opens the archive. Unknown counts must not masquerade as 0.
  const count = reviewsQuery.data ? String(Math.max(total, reviews.length)) :
    availability.isError || reviewsQuery.isError ? "unavailable" :
    availability.data && !availability.data.ready ? "not set up" : "loading…";
  return closedTask ? <TaskHistoryDisclosure label={`Reviews: ${count}`}>{content}</TaskHistoryDisclosure> : content;
}
