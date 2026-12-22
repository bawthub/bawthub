/**
 * TASK-3276: tells the voice server which device should read a reply aloud.
 *
 * Every device with a chat open and Speak responses on listens to the same
 * reply. The server speaks it on one: the device whose message started the
 * turn, else the one with the most recent input. This page reports both over
 * its chat voice socket (one per page, see useStreamingVoice):
 *   {type:"sent", message_id}  a message this page sent for the socket's bot
 *   {type:"active", ago_ms}    the user's latest input on this page
 */

import { DESKTOP_AVATAR, desktopChooseBot } from "../../avatar/desktopMode";
import { useVoiceCallControls } from "../../voiceCallControls";

type Frame = Record<string, unknown>;

/** Claims older than this can't still be waiting for their reply to start. */
const SENT_TTL_MS = 10 * 60_000;
/** Input is reported at most this often; recency only needs seconds. */
const ACTIVE_REPORT_MS = 5_000;
/** A chat voice socket not open by now is closed so its owner redials. */
export const CHAT_VOICE_CONNECT_TIMEOUT_MS = 4_000;

let lastInputAt = 0;
let lastReportedAt = 0;
let sent: { botId: string; id: string; at: number }[] = [];
let socket: { botId: string; send: (frame: Frame) => void } | null = null;

function prune(now: number) {
  sent = sent.filter((s) => now - s.at < SENT_TTL_MS);
}

function report(now: number) {
  lastReportedAt = now;
  socket?.send({ type: "active", ago_ms: Math.max(0, now - lastInputAt) });
}

/** A message for `botId` is being sent from this page. */
export function noteSentMessage(botId: string, messageId: string): void {
  const now = Date.now();
  prune(now);
  sent.push({ botId, id: messageId, at: now });
  lastInputAt = now;
  if (socket?.botId === botId) socket.send({ type: "sent", message_id: messageId });
  report(now);
}

/** Bots whose avatar view is open on this page (TASK-3573). */
const avatarViews = new Map<string, number>();

/**
 * An avatar view for `botId` opened on this page: its socket always reads that
 * bot's replies, even when another tab or phone is also listening. Returns the
 * close.
 */
export function openAvatarView(botId: string): () => void {
  avatarViews.set(botId, (avatarViews.get(botId) ?? 0) + 1);
  if (socket?.botId === botId) socket.send({ type: "avatar", open: true });
  return () => {
    const left = (avatarViews.get(botId) ?? 1) - 1;
    if (left > 0) avatarViews.set(botId, left);
    else avatarViews.delete(botId);
    if (left <= 0 && socket?.botId === botId) socket.send({ type: "avatar", open: false });
  };
}

/** Helps the server tell whether two pages run on one computer. */
export function computerQuery(): string {
  const cores = globalThis.navigator?.hardwareConcurrency;
  return cores ? `&cores=${cores}` : "";
}

/** The user touched or typed on this page. */
export function noteUserInput(): void {
  const now = Date.now();
  lastInputAt = now;
  if (now - lastReportedAt >= ACTIVE_REPORT_MS) report(now);
}

/**
 * Bind the page's open voice socket. Replays recent claims for its bot and the
 * last input time, so a reconnect between send and reply keeps the claim.
 * Returns the detach.
 */
export function attachSpeakerClaims(botId: string, send: (frame: Frame) => void): () => void {
  const mine = { botId, send };
  socket = mine;
  const now = Date.now();
  prune(now);
  for (const s of sent) if (s.botId === botId) send({ type: "sent", message_id: s.id });
  if (avatarViews.has(botId)) send({ type: "avatar", open: true });
  if (lastInputAt > 0) report(now);
  return () => {
    if (socket === mine) socket = null;
  };
}

/**
 * Open the page's chat voice socket (`wsBase` is the backend's ws origin).
 * While it is open it carries this page's claims, and pointer/key input on the
 * page is reported (a delivery or scheduled turn speaks on the device used
 * last). Everything is released when the socket closes.
 */
export function openChatVoiceSocket(
  wsBase: string,
  botId: string,
  userId: string,
  voiceId: string,
): WebSocket {
  const ws = new WebSocket(
    `${wsBase}/v1/tts/chat/turns` +
      `?bot_id=${encodeURIComponent(botId)}` +
      `&user_id=${encodeURIComponent(userId)}` +
      `&voice=${encodeURIComponent(voiceId)}` +
      // TASK-3300/3794: the desktop avatar window speaks its bot's replies to
      // messages sent from the computer it runs on.
      (DESKTOP_AVATAR ? "&stage=1" : "") +
      computerQuery(),
  );
  const onInput = () => noteUserInput();
  let detach: (() => void) | null = null;
  // TASK-3461: a browser handshakes one WebSocket per host at a time, so this
  // socket left CONNECTING (dead network after the app resumed) queued a call's
  // socket behind it and the call heard nothing. Close it so the owner redials.
  const connectTimer = setTimeout(() => {
    if (ws.readyState === WebSocket.CONNECTING) ws.close();
  }, CHAT_VOICE_CONNECT_TIMEOUT_MS);
  ws.addEventListener("close", () => clearTimeout(connectTimer));
  // TASK-3504: the server moves the desktop window to the bot the user is
  // using on another page.
  if (DESKTOP_AVATAR) {
    ws.addEventListener("message", (event) => {
      if (typeof event.data !== "string" || !event.data.includes('"follow"')) return;
      try {
        const msg = JSON.parse(event.data) as Frame;
        // The bot on the line stays up while this window runs its call.
        if (useVoiceCallControls.getState().localControls?.inCall) return;
        if (msg.type === "follow" && typeof msg.bot_id === "string" && msg.bot_id && msg.bot_id !== botId) {
          desktopChooseBot(msg.bot_id);
        }
      } catch {
        // Not a frame for us.
      }
    });
  }
  ws.addEventListener("open", () => {
    clearTimeout(connectTimer);
    detach = attachSpeakerClaims(botId, (frame) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame));
    });
    window.addEventListener("pointerdown", onInput, { passive: true, capture: true });
    window.addEventListener("keydown", onInput, { capture: true });
  });
  ws.addEventListener("close", () => {
    detach?.();
    window.removeEventListener("pointerdown", onInput, { capture: true });
    window.removeEventListener("keydown", onInput, { capture: true });
  });
  return ws;
}

/** Test seam. */
export function resetSpeakerClaimsForTests(): void {
  lastInputAt = 0;
  lastReportedAt = 0;
  sent = [];
  socket = null;
  avatarViews.clear();
}
