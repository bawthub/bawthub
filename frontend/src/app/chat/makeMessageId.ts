import { randomUuid } from "@/lib/randomUuid";

/**
 * Canonical message-id mint (EPIC TASK-217 / TASK-357, Invariant 1).
 *
 * Every client-side message id is a real UUID v4 *from birth*, so the id is
 * final the moment a message is created and never needs a later reconciliation
 * swap from an optimistic `local-*` string to a server UUID.
 *
 * This hoists the `makeUuid()` that previously lived (private) inside
 * `useUnifiedEventStream.ts` so all mint sites share one implementation.
 *
 * The fallback matters: `crypto.randomUUID()` requires a secure context
 * (HTTPS) in some browsers, so headless Chromium over plain HTTP (and older
 * embedded webviews) would throw without it. The fallback produces a spec-shape
 * v4 UUID that satisfies the same
 * /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/ regex the
 * backend and harness assert on.
 *
 * NOTE: this file only MINTS new ids. The optimistic-id -> server-UUID
 * reconciliation layer (the activity re-key sweep, the id-map builder, the
 * stream user-message re-key, the local-assistant timestamp fixup, and the
 * resume-scan fingerprint fold) was DELETED in P3 (TASK-359) — it only existed
 * to swap ids that used to change, and ids no longer change. The client now
 * sends its streaming assistant id as `assistant_message_id`, so new turns
 * share one assistant id end to end. The message-array dedup keeps a content
 * phase for legacy `local-*` rows still present in persisted history.
 */
export function makeMessageId(): string {
  // The secure-context fallback lives in the shared mint (TASK-1287).
  return randomUuid();
}
