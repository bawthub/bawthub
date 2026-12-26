import { chatDebug } from "../chatDebug";
import { applyStreamEvent } from "./applyStreamEvent";
import { markStreamDelivered } from "./deliveredStreams";
import { UNCONFIRMED_DELIVERY } from "./deliveryOutcome";
import { ReplyAccumulator } from "./replyAccumulator";
import { createSseDataReader } from "./sseData";
import { describeStreamFailure } from "./streamFailure";
import type { StreamRun } from "./streamRun";

/** End a run on a thrown error; a stopped or replaced run changes nothing on screen. */
export function endRunWithError(run: StreamRun, err: unknown, context: string, beforeError?: () => void): void {
  const failure = describeStreamFailure(err);
  run.settle({ ok: false, error: failure.message });
  run.finish({ ok: false, error: failure.message });
  if (!run.isCurrent()) return;
  chatDebug(failure.aborted ? "abort" : "err", run.key, err);
  if (!failure.aborted) console.error(`[ChatStreamContext] ${context}:`, err);
  beforeError?.();
  run.update((prev) => ({ ...prev, status: "error", error: failure.message }));
}

/** Read an accepted chat response to its end, updating the stream as it arrives. */
export async function readChatStream(reader: ReadableStreamDefaultReader<Uint8Array>, run: StreamRun): Promise<void> {
  const stopReading = () => reader.cancel().catch(() => {});
  const reply = new ReplyAccumulator(run.isAgentBot);
  const flush = () => {
    const snapshot = reply.takePending();
    if (!snapshot) return;
    run.update((prev) => ({
      ...prev,
      ...snapshot,
      ...(snapshot.content !== undefined
        ? { assistantMessage: { ...prev.assistantMessage, content: snapshot.content } } : {}),
    }));
  };
  // One update per frame. A fast model sends 50-100 tokens a second, and each
  // update re-renders every consumer of ChatStreamContext.
  let flushScheduled = false;
  const scheduleFlush = () => {
    if (flushScheduled) return;
    flushScheduled = true;
    requestAnimationFrame(() => {
      flushScheduled = false;
      flush();
    });
  };

  try {
    if (!run.isCurrent()) return void await stopReading();
    run.onFlush(flush);
    const readData = createSseDataReader();
    // TASK-2767: only a protocol terminal ([DONE] or a final finish_reason)
    // proves the reply arrived whole; a bare EOF doesn't.
    let sawProtocolTerminal = false;
    // An event that couldn't be read or applied: the reply here has a gap.
    let lostChunk = false;
    let chunks = 0;
    let bytes = 0;
    let lastChunkLogAt = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (!run.isCurrent()) return void await stopReading();
      if (done) break;
      chunks++;
      bytes += value.byteLength;
      if (Date.now() - lastChunkLogAt >= 1000) {
        lastChunkLogAt = Date.now();
        chatDebug("chunk", run.key, { n: chunks, bytes });
      }

      for (const data of readData(value)) {
        if (data === "[DONE]") { sawProtocolTerminal = true; continue; }
        let event;
        try {
          event = JSON.parse(data);
        } catch (error) {
          lostChunk = true;
          console.error("[ChatStreamContext] Unreadable stream chunk", { userMessageId: run.userMessageId }, error);
          continue;
        }
        try {
          const result = applyStreamEvent(run, reply, event);
          if (result === "ended") return void await stopReading();
          if (result === "terminal") sawProtocolTerminal = true;
        } catch (error) {
          // One bad event must not end the reply; turn end reloads it.
          lostChunk = true;
          console.error("[ChatStreamContext] Stream chunk failed", {
            type: event?.object, turnId: event?.turn_id ?? null, userMessageId: run.userMessageId,
          }, error);
        }
        if (reply.hasPending) scheduleFlush();
      }
    }

    chatDebug("done", run.key, { chunks, bytes, contentLen: reply.content.length });
    // Write the last tokens before the status flips, so the final state always
    // shows the complete message.
    flush();
    run.update((prev) => ({ ...prev, status: "idle", protocolComplete: sawProtocolTerminal }));
    // TASK-2767: the whole reply arrived here; turn end needn't reload history.
    if (run.isCurrent() && sawProtocolTerminal && !lostChunk) markStreamDelivered(run.botId, run.assistantMessageId, reply.content);
    run.settle({ ok: true, kind: "complete" });
    run.finish({ ok: true, kind: "complete" });
  } catch (err: unknown) {
    endRunWithError(run, err, "Stream error", flush);
  } finally {
    run.settle({ ok: false, error: UNCONFIRMED_DELIVERY });
    run.finish({ ok: false, error: UNCONFIRMED_DELIVERY });
  }
}
