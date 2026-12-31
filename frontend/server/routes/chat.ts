/**
 * Dedicated chat routes — side-effect routes that can't be handled by
 * the generic proxy middleware.
 *
 * POST /api/chat       — SSE stream of the reply
 * POST /api/chat/uploads — entity_id injection + multipart streaming
 * GET  /api/chat/auth  — returns authenticated user info
 */

import { Hono, type Context } from "hono";
import { isStreamFailureWarning } from "@/lib/streamWarnings";
import type { AppEnv } from "../lib/env";
import { boundUser, proxyIdentityFailed, signInStatus, verifiedUser } from "../lib/identity/requestUser";
import { inspectionChatHeaders } from "../lib/auth/inspectionChatAdmission";
import { chatOpsRoutes } from "./chat-ops";
import { operatorAuthorization } from "../lib/auth/operatorBearer";
import { llmFetch, llmUnavailable } from "../lib/llmFetch";
import { APP_UNREACHABLE, failedToConnect } from "../lib/upstreamUnreachable";

const UNAVAILABLE = "upstream unavailable";

/** llm-bawt's reply as it came, or its text as `detail` when it isn't JSON. */
async function relayJson(c: Context, upstream: Response): Promise<Response> {
  const text = await upstream.text();
  try {
    return c.json(JSON.parse(text), upstream.status as 200);
  } catch {
    return c.json({ ok: false, detail: text || "empty upstream response" }, upstream.status as 200);
  }
}

export const chatRoutes = new Hono<AppEnv>();
chatRoutes.route("/", chatOpsRoutes);

// ── POST /api/chat — SSE stream of the reply ────

chatRoutes.post("/api/chat/steer", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    turnId?: string;
    message?: string;
    messageId?: string;
    contentOffset?: number;
    botId?: string;
    userId?: string;
    /** `next` (default upstream) queues for the tool boundary; `now` interrupts. */
    priority?: unknown;
    allowQueue?: unknown;
    sessionId?: unknown;
    /** TASK-774: uploaded image asset IDs that ride the steer. */
    attachmentIds?: unknown;
    /** TASK-4901: the waiting message to add it to. */
    join?: unknown;
  };
  const turnId = (body.turnId || "").trim();
  const message = (body.message || "").trim();
  const messageId = (body.messageId || "").trim();
  const contentOffset = body.contentOffset;
  const botId = (body.botId || "").trim();
  const userId = boundUser(c, body.userId);
  if (userId instanceof Response) return userId;
  const { priority, allowQueue, sessionId } = body;
  if (sessionId !== undefined && sessionId !== null &&
      (typeof sessionId !== "string" || !sessionId.trim())) {
    return c.json({ ok: false, detail: "sessionId must be a nonempty string or null" }, 400);
  }
  // TASK-3406: an image-only steer has no text; attachmentIds carry it.
  const hasImages = Array.isArray(body.attachmentIds) && body.attachmentIds.length > 0;
  if (!turnId || (!message && !hasImages) || !messageId || !botId) {
    return c.json(
      { ok: false, detail: "turnId, message (or attachmentIds), messageId, and botId are required" },
      400,
    );
  }
  if (allowQueue !== undefined && typeof allowQueue !== "boolean") {
    return c.json({ ok: false, detail: "allowQueue must be boolean" }, 400);
  }
  if (priority !== undefined && priority !== "now" && priority !== "next") {
    return c.json({ ok: false, detail: 'priority must be "now" or "next"' }, 400);
  }
  const { attachmentIds } = body;
  if (attachmentIds !== undefined && !(Array.isArray(attachmentIds) && attachmentIds.length <= 8 &&
      attachmentIds.every((id) => typeof id === "string" && id.trim()))) {
    return c.json({ ok: false, detail: "attachmentIds must be up to 8 nonempty strings" }, 400);
  }

  try {
    const upstream = await llmFetch(c, "/v1/chat/steer", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        turn_id: turnId,
        message,
        message_id: messageId,
        ...(typeof contentOffset === "number" && Number.isFinite(contentOffset)
          ? { content_offset: Math.max(0, Math.floor(contentOffset)) }
          : {}),
        bot_id: botId,
        user_id: userId,
        ...(priority ? { priority } : {}),
        ...(allowQueue !== undefined ? { allow_queue: allowQueue } : {}),
        ...(typeof sessionId === "string" ? { session_id: sessionId.trim() } : {}),
        ...(Array.isArray(attachmentIds) && attachmentIds.length
          ? { attachment_ids: attachmentIds.map((id) => (id as string).trim()) }
          : {}),
        ...(typeof body.join === "string" && body.join ? { join: body.join } : {}),
      }),
    });
    return await relayJson(c, upstream);
  } catch (err) {
    return llmUnavailable(c, err, { ok: false, detail: UNAVAILABLE });
  }
});

chatRoutes.post("/api/chat/steer/cancel", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    turnId?: string; messageId?: string; botId?: string; userId?: string;
  };
  if (!body.turnId || !body.messageId || !body.botId) {
    return c.json({ ok: false, detail: "turnId, messageId, and botId are required" }, 400);
  }
  const userId = boundUser(c, body.userId);
  if (userId instanceof Response) return userId;
  try {
    const upstream = await llmFetch(c, "/v1/chat/steer/cancel", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ turn_id: body.turnId, message_id: body.messageId,
        bot_id: body.botId, user_id: userId }),
    });
    return await relayJson(c, upstream);
  } catch (err) {
    return llmUnavailable(c, err, { ok: false, detail: UNAVAILABLE });
  }
});

chatRoutes.post("/api/chat/steer/escalate", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as {
    turnId?: string; messageId?: string; botId?: string; userId?: string;
  };
  if (!body.turnId || !body.messageId || !body.botId) {
    return c.json({ ok: false, detail: "turnId, messageId, and botId are required" }, 400);
  }
  const userId = boundUser(c, body.userId);
  if (userId instanceof Response) return userId;
  try {
    const upstream = await llmFetch(c, "/v1/chat/steer/escalate", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ turn_id: body.turnId, message_id: body.messageId,
        bot_id: body.botId, user_id: userId }),
    });
    return await relayJson(c, upstream);
  } catch (err) {
    return llmUnavailable(c, err, { ok: false, detail: UNAVAILABLE });
  }
});

/** TASK-1749: force the caller's own system-held chat message past the hold.
 * The user is bound server-side; llm-bawt refuses any row that isn't theirs. */
chatRoutes.post("/api/chat/delivery/send-now", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { deliveryId?: string; userId?: string };
  if (!body.deliveryId) return c.json({ ok: false, detail: "deliveryId is required" }, 400);
  const userId = boundUser(c, body.userId);
  if (userId instanceof Response) return userId;
  try {
    const upstream = await llmFetch(c, `/v1/inter-bot-deliveries/${encodeURIComponent(body.deliveryId)}/send-now`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ user_id: userId }),
    });
    return await relayJson(c, upstream);
  } catch (err) {
    return llmUnavailable(c, err, { ok: false, detail: UNAVAILABLE });
  }
});

// llm-bawt's public stream sends BawtHub-only frames as SSE comments, which
// OpenAI clients ignore: the admission receipt, and (TASK-1144) every other
// extension frame (warnings, usage, animation, ask-user, server-run tools).
const BAWT_EVENT_COMMENTS = [": llm-bawt-admission ", ": llm-bawt-event "];

// llm-bawt's response adapter turns its own failure warnings into the public
// stream error verbatim, category included ("request_failed: system_frozen: …",
// TASK-1233). Only a bare exception message still needs one.
/** The chat warning for a public stream error: the original warning, not a re-wrap of it. */
export function streamErrorWarning(message: string): string {
  return isStreamFailureWarning(message) ? message : `request_failed: ${message}`;
}

/** Restore the data frames BawtHub's chat UI consumes from the public OpenAI stream. */
export function proxyChatEventLine(line: string): string {
  const prefix = BAWT_EVENT_COMMENTS.find((candidate) => line.startsWith(candidate));
  if (prefix) {
    return `data: ${line.slice(prefix.length)}`;
  }
  if (line.startsWith("data: ")) {
    try {
      const payload = JSON.parse(line.slice(6)) as { error?: { message?: unknown } };
      if (typeof payload.error?.message === "string") {
        return `data: ${JSON.stringify({
          object: "service.warning", warnings: [streamErrorWarning(payload.error.message)],
        })}`;
      }
    } catch {
      // Pass through incomplete/unrelated frames unchanged.
    }
  }
  return line;
}

/** The reply with each line restored for the chat UI. Cancelling it cancels llm-bawt's stream. */
function chatUiStream(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      const lines = (buffer + decoder.decode(chunk, { stream: true })).split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) controller.enqueue(encoder.encode(`${proxyChatEventLine(line)}\n`));
    },
    flush(controller) {
      if (buffer) controller.enqueue(encoder.encode(proxyChatEventLine(buffer)));
    },
  }));
}

chatRoutes.post("/api/chat", async (c) => {
  try {
    const body = await c.req.json();
    const {
      messages,
      botId,
      user,
      time_zone,
      tts_mode,
      avatar_visible,
      animations,
      include_summaries,
      inject_user_prefix,
      assistant_mode,
      augment_memory,
      forward_full_message_list,
      user_message_id,
      assistant_message_id,
      parent_turn_id,
      answered_question_id,
      session_id,
      lane,
      send_past_freeze,
      after_turn,
      join,
    } = body;

    const normalizedMessages = Array.isArray(messages)
      ? messages.filter(
          (message: unknown) => message && typeof message === "object",
        )
      : [];

    const latestMessage =
      normalizedMessages[normalizedMessages.length - 1];
    const outgoingMessages = forward_full_message_list
      ? normalizedMessages
      : [latestMessage];

    if (!latestMessage) {
      return c.json({ error: "At least one message is required" }, 400);
    }

    const userId = boundUser(c, user);
    if (userId instanceof Response) return userId;

    const outBody: Record<string, unknown> = {
      messages: outgoingMessages,
      stream: true,
      bot_id: botId,
      user: userId,
      augment_memory: augment_memory ?? true,
    };
    if (typeof time_zone === "string") outBody.time_zone = time_zone;
    if (tts_mode !== undefined) outBody.tts_mode = tts_mode;
    if (avatar_visible !== undefined) outBody.avatar_visible = Boolean(avatar_visible);
    if (Array.isArray(animations)) outBody.animations = animations;
    if (include_summaries !== undefined)
      outBody.include_summaries = include_summaries;
    if (inject_user_prefix !== undefined)
      outBody.inject_user_prefix = inject_user_prefix;
    // TASK-3888: a side chat send; never downgraded to Main.
    if (lane === "side") outBody.lane = "side";
    // TASK-2984: the phone's side-key assistant sheet.
    if (assistant_mode === true) outBody.assistant_mode = true;
    if (typeof user_message_id === "string" && user_message_id.length > 0) {
      outBody.user_message_id = user_message_id;
    }
    if (
      typeof assistant_message_id === "string" &&
      assistant_message_id.length > 0
    ) {
      outBody.assistant_message_id = assistant_message_id;
    }
    if (typeof parent_turn_id === "string" && parent_turn_id.length > 0) {
      outBody.parent_turn_id = parent_turn_id;
    }
    if (
      typeof answered_question_id === "string" &&
      answered_question_id.length > 0
    ) {
      outBody.answered_question_id = answered_question_id;
    }
    // TASK-254: explicit-thread turn — llm-bawt validates ownership (404/410)
    // and scopes persistence + context assembly to this session (TASK-251).
    if (typeof session_id === "string" && session_id.length > 0) {
      outBody.session_id = session_id;
    }
    // TASK-2853: the user confirmed Send anyway on a freeze refusal.
    if (send_past_freeze === true) outBody.send_past_freeze = true;
    // TASK-3514: "Send after this turn" waits for its own turn, never steers.
    if (after_turn === true) outBody.after_turn = true;
    // TASK-4901: the waiting message to add it to, if it still waits.
    if (typeof join === "string" && join) outBody.join = join;

    const response = await llmFetch(c, "/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-LLM-Bawt-Response-Mode": "openai",
        "X-LLM-Bawt-Admission-Events": "comment",
        "X-LLM-Bawt-Extension-Events": "comment",
        ...inspectionChatHeaders(c),
      },
      body: JSON.stringify(outBody),
      signal: c.req.raw.signal,
      timeoutMs: null,
    });

    if (!response.ok) {
      const error = await response.text();
      console.error(
        `[chat/route] LLM error ${response.status}:`,
        error.slice(0, 500),
      );
      return new Response(`LLM Error: ${error}`, {
        status: response.status,
      });
    }

    const stream = response.body;
    if (!stream) {
      return new Response("No response stream", { status: 500 });
    }

    return new Response(chatUiStream(stream), {
      headers: {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      },
    });
  } catch (error) {
    // TASK-3316: nothing reached llm-bawt, so the browser holds and re-sends it.
    if (failedToConnect(error)) return llmUnavailable(c, error, { error: APP_UNREACHABLE });
    console.error("Chat API error:", error);
    return c.json({ error: "Failed to process chat request" }, 500);
  }
});

// ── POST /api/chat/uploads — entity_id injection + streaming ─────────

chatRoutes.post("/api/chat/uploads", async (c) => {
  try {
    // Owner = the request's user; a client X-Entity-Hint may only confirm it.
    const entityId = boundUser(c, c.req.header("x-entity-hint"));
    if (entityId instanceof Response) return entityId;

    const incomingUrl = new URL(c.req.url);
    const forwardHeaders: Record<string, string> = {
      "X-Entity-Id": entityId,
    };
    const contentType = c.req.header("content-type");
    if (contentType) forwardHeaders["Content-Type"] = contentType;
    const contentLength = c.req.header("content-length");
    if (contentLength) forwardHeaders["Content-Length"] = contentLength;

    const upstream = await llmFetch(c, `/v1/uploads${incomingUrl.search}`, {
      method: "POST",
      headers: forwardHeaders,
      body: c.req.raw.body,
      // Required by Node's fetch for streamed request bodies
      ...{ duplex: "half" as const },
      signal: c.req.raw.signal,
      // A large file on a slow phone; the browser's cancel still ends it.
      timeoutMs: null,
    });

    const responseHeaders = new Headers();
    const upstreamContentType = upstream.headers.get("content-type");
    if (upstreamContentType)
      responseHeaders.set("Content-Type", upstreamContentType);

    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch (error) {
    return llmUnavailable(c, error, failedToConnect(error) ? { error: APP_UNREACHABLE } : {});
  }
});

// DELETE /api/chat/uploads — owner-scoped deletion
chatRoutes.delete("/api/chat/uploads", async (c) => {
  try {
    const entityId = boundUser(c, c.req.header("x-entity-hint"));
    if (entityId instanceof Response) return entityId;

    const id = c.req.query("id");
    if (!id) {
      return c.json({ error: "id is required" }, 400);
    }

    const upstream = await llmFetch(
      c,
      `/v1/uploads/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        headers: { "X-Entity-Id": entityId },
        signal: c.req.raw.signal,
      },
    );

    const responseHeaders = new Headers();
    const upstreamContentType = upstream.headers.get("content-type");
    if (upstreamContentType)
      responseHeaders.set("Content-Type", upstreamContentType);

    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  } catch (error) {
    return llmUnavailable(c, error);
  }
});

// ── GET /api/chat/pending-questions — hydration proxy ─────────────────

chatRoutes.get("/api/chat/pending-questions", async (c) => {
  const botId = (c.req.query("botId") || "").trim();
  const limit = (c.req.query("limit") || "50").trim();
  const includeResolved = c.req.query("includeResolved") === "true";
  // Always scoped to the request's user — never an unscoped (all users) list.
  const userId = boundUser(c, ...c.req.queries("userId") ?? [], ...c.req.queries("user_id") ?? []);
  if (userId instanceof Response) return userId;

  try {
    const upstream = new URLSearchParams();
    if (botId) upstream.set("bot_id", botId);
    upstream.set("user_id", userId);
    if (limit) upstream.set("limit", limit);
    if (includeResolved) upstream.set("include_resolved", "true");

    const res = await llmFetch(c, `/v1/chat/pending-questions?${upstream}`);
    const data = await res.json();
    return c.json(data, res.status as 200);
  } catch (err) {
    return llmUnavailable(c, err, { data: [], detail: UNAVAILABLE });
  }
});

// ── POST /api/chat/questions/:id/answer — answer proxy (TASK-269) ─────
//
// The picker UIs (DockedQuestion, AskUserQuestionInline) POST a deferred
// AskUserQuestion answer here.  Proxy it to llm-bawt's canonical
// `POST /v1/chat/questions/{id}/answer`, translating the client's camelCase
// `botId`/`userId` to the snake_case body the backend Pydantic model expects.
// The `responses` items are already snake_case (question_id/selected/other),
// and `result`/`dismiss` match backend field names verbatim.

chatRoutes.post("/api/chat/questions/:id/answer", async (c) => {
  const questionId = c.req.param("id");
  const body = (await c.req.json().catch(() => ({}))) as {
    botId?: string;
    userId?: string;
    responses?: unknown;
    free_text?: string;
    result?: string;
    dismiss?: boolean;
  };

  const botId = (body.botId || "").trim();
  if (!botId) {
    return c.json({ ok: false, detail: "botId is required" }, 400);
  }

  const userId = boundUser(c, body.userId);
  if (userId instanceof Response) return userId;

  const upstreamBody: Record<string, unknown> = { bot_id: botId, user_id: userId };
  if (body.responses !== undefined) upstreamBody.responses = body.responses;
  if (body.free_text !== undefined) upstreamBody.free_text = body.free_text;
  if (body.result !== undefined) upstreamBody.result = body.result;
  if (body.dismiss !== undefined) upstreamBody.dismiss = body.dismiss;

  try {
    const upstream = `/v1/chat/questions/${encodeURIComponent(questionId)}/answer`;
    const res = await llmFetch(c, upstream, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(upstreamBody),
    });
    const data = await res.json().catch(() => null);
    return c.json(data ?? { ok: false, detail: "empty upstream response" }, res.status as 200);
  } catch (err) {
    return llmUnavailable(c, err, { ok: false, detail: UNAVAILABLE });
  }
});

// ── POST /api/chat/questions/answer-spoken — spoken reply (TASK-3268) ──
//
// A short reply ("yes", "the second one") answers the presented question if
// it names one of its options. llm-bawt holds the one matcher, shared with
// calls; answered=false means send the text as an ordinary message.

chatRoutes.post("/api/chat/questions/answer-spoken", async (c) => {
  const body = (await c.req.json().catch(() => ({}))) as { botId?: string; userId?: string; questionId?: string; text?: string };
  const botId = (body.botId || "").trim();
  const questionId = (body.questionId || "").trim();
  if (!botId || !questionId || typeof body.text !== "string") {
    return c.json({ answered: false, detail: "botId, questionId and text are required" }, 400);
  }
  const userId = boundUser(c, body.userId);
  if (userId instanceof Response) return userId;
  try {
    const res = await llmFetch(c, "/v1/chat/questions/answer-spoken", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ bot_id: botId, user_id: userId, question_id: questionId, text: body.text }),
    });
    const data = await res.json().catch(() => null);
    return c.json(data ?? { answered: false, detail: "empty upstream response" }, res.status as 200);
  } catch (err) {
    return llmUnavailable(c, err, { answered: false, detail: UNAVAILABLE });
  }
});

// ── GET /api/chat/approvals — hydration proxy ─────────────────────────

chatRoutes.get("/api/chat/approvals", async (c) => {
  // user_id=U is sent always; llm-bawt ignores it until TASK-1340 adds the
  // owner filter, then this list is scoped with no BawtHub change.
  const userId = boundUser(c, ...c.req.queries("userId") ?? [], ...c.req.queries("user_id") ?? []);
  if (userId instanceof Response) return userId;
  // The request list needs the service bearer (TASK-2370).
  const authorization = operatorAuthorization(c);
  if (authorization instanceof Response) return authorization;
  const botId = (c.req.query("botId") || "").trim();
  const status = (c.req.query("status") || "pending").trim();
  const limit = (c.req.query("limit") || "100").trim();
  const offset = (c.req.query("offset") || "0").trim();

  try {
    const upstream = new URLSearchParams();
    upstream.set("user_id", userId);
    if (botId) upstream.set("bot_id", botId);
    // Explicit history lookup; omission still defaults to pending above.
    if (status && status !== "all") upstream.set("status", status);
    if (limit) upstream.set("limit", limit);
    upstream.set("offset", offset);

    const res = await llmFetch(c, `/v1/tool-approval-requests?${upstream}`, { headers: { Authorization: authorization } });
    const data = await res.json();
    return c.json(data, res.status as 200);
  } catch (err) {
    return llmUnavailable(c, err, { requests: [], detail: UNAVAILABLE });
  }
});

// ── POST /api/chat/approvals/:id/resolve — resolve approval-gated tool (TASK-305) ──
//
// Proxies to llm-bawt POST /v1/chat/approvals/{id}/resolve. On approve, upstream
// plants a one-shot grant before returning; the client must then dispatch the
// continuation turn (resume=parent_turn_id) or the turn is left stranded. Cancel
// drops silently (continuation_prompt=null, cancelled=true). Returns the llm-bawt
// shape verbatim: { ok, detail, status, request_id, bot_id, continuation_prompt,
// parent_turn_id, already_resolved? }.

chatRoutes.post("/api/chat/approvals/:id/resolve", async (c) => {
  const requestId = (c.req.param("id") || "").trim();
  if (!requestId) {
    return c.json({ ok: false, detail: "approval request id is required" }, 400);
  }

  let body: {
    decision?: string;
    botId?: string;
    userId?: string;
    resolvedBy?: string;
    message?: string;
    dispatch_continuation?: boolean;
    dispatchContinuation?: boolean;
  };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: false, detail: "invalid JSON body" }, 400);
  }

  const decision = (body.decision || "").trim().toLowerCase();
  if (
    decision !== "approve" &&
    decision !== "deny" &&
    decision !== "cancel" &&
    decision !== "respond"
  ) {
    return c.json(
      { ok: false, detail: "decision must be 'approve', 'deny', 'cancel', or 'respond'" },
      400,
    );
  }

  const botId = (body.botId || "").trim();
  const userId = boundUser(c, body.userId, body.resolvedBy);
  if (userId instanceof Response) return userId;
  // Resolution needs the service bearer (TASK-2370); bots resolve through ops-approvals.
  const authorization = operatorAuthorization(c);
  if (authorization instanceof Response) return authorization;

  try {
    const url = `/v1/chat/approvals/${encodeURIComponent(requestId)}/resolve`;
    const upstream = await llmFetch(c, url, {
      timeoutMs: 60_000,
      method: "POST",
      headers: { "content-type": "application/json", Authorization: authorization },
      body: JSON.stringify({
        decision,
        bot_id: botId,
        user_id: userId,
        resolved_by: userId,
        message: body.message || "",
        // Chat owns its continuation; preserve explicit false across the proxy.
        dispatch_continuation: body.dispatch_continuation ?? body.dispatchContinuation ?? false,
      }),
    });
    const text = await upstream.text();
    try {
      return c.json(JSON.parse(text), upstream.status as 200);
    } catch {
      return c.body(text, upstream.status as 200, { "content-type": "application/json" });
    }
  } catch (err) {
    return llmUnavailable(c, err, { ok: false, detail: UNAVAILABLE });
  }
});

// ── GET /api/chat/auth — return authenticated user info ──────────────

chatRoutes.get("/api/chat/auth", async (c) => {
  // Only a proven identity is reported; a picker selection is not sign-in.
  // `sign_in` tells the client whether BawtHub sign-in is on (TASK-1467).
  const sign_in = signInStatus(c);
  const user = verifiedUser(c);
  // `identity_unresolved`: the trusted proxy named someone no user profile
  // matches. The picker can't help (userGuard refuses it), so the client
  // shows that instead of asking who you are (TASK-1564).
  if (!user) return c.json({ user: null, email: null, entity_id: null, sign_in, identity_unresolved: proxyIdentityFailed(c) });
  return c.json({ user: user.id, email: user.email || null, entity_id: user.id, sign_in });
});
