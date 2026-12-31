/**
 * TASK-3276: tells the voice server which device should read a reply aloud.
 *
 * Every device with a chat open and Speak responses on listens to the same
 * reply. The server speaks it on one: the device whose message started the
 * turn, else the one with the most recent input. This page reports both over
 * its chat voice sockets (one per open bot, see useStreamingVoice):
 *   {type:"sent", message_id}  a message this page sent for the socket's bot
 *   {type:"active", ago_ms}    the user's latest input on this page
 */

import { DESKTOP_AVATAR } from "@/lib/desktopMode";
import { noteBotMessaged } from "../../callWindows/botInUse";
import { browserQuery } from "../../callWindows/pageId";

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
/** Messages this window sent, kept over a reload: a bot acting on one acts here (TASK-4913). */
const SENT_HERE_KEY = "chat-sent-here";
const SENT_HERE_LIMIT = 50;
let sentHere: string[] | null = null;
/** The open voice socket of each bot on this page (split screen has several). */
const sockets = new Map<string, (frame: Frame) => void>();

function prune(now: number) {
  sent = sent.filter((s) => now - s.at < SENT_TTL_MS);
}

function report(now: number) {
  lastReportedAt = now;
  for (const send of sockets.values()) send({ type: "active", ago_ms: Math.max(0, now - lastInputAt) });
}

function idsSentHere(): string[] {
  if (sentHere) return sentHere;
  try {
    const kept: unknown = JSON.parse(sessionStorage.getItem(SENT_HERE_KEY) ?? "[]");
    sentHere = Array.isArray(kept) ? kept.filter((id) => typeof id === "string") : [];
  } catch {
    sentHere = [];
  }
  return sentHere;
}

/** This window sent the message. One added to a running turn needs only this: that turn's voice is already claimed. */
export function noteSentHere(messageId: string): void {
  sentHere = [...idsSentHere().filter((id) => id !== messageId), messageId].slice(-SENT_HERE_LIMIT);
  try {
    sessionStorage.setItem(SENT_HERE_KEY, JSON.stringify(sentHere));
  } catch {
    // Storage is full or blocked: it lasts until a reload.
  }
}

export const wasSentHere = (messageId: string) => idsSentHere().includes(messageId);

/** A message for `botId` is being sent from this page. */
export function noteSentMessage(botId: string, messageId: string): void {
  const now = Date.now();
  prune(now);
  sent.push({ botId, id: messageId, at: now });
  noteSentHere(messageId);
  lastInputAt = now;
  sockets.get(botId)?.({ type: "sent", message_id: messageId });
  report(now);
  noteBotMessaged(botId);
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
  sockets.get(botId)?.({ type: "avatar", open: true });
  return () => {
    const left = (avatarViews.get(botId) ?? 1) - 1;
    if (left > 0) avatarViews.set(botId, left);
    else avatarViews.delete(botId);
    if (left <= 0) sockets.get(botId)?.({ type: "avatar", open: false });
  };
}

/** The user touched or typed on this page. */
export function noteUserInput(): void {
  const now = Date.now();
  lastInputAt = now;
  if (now - lastReportedAt >= ACTIVE_REPORT_MS) report(now);
}

/**
 * Bind `botId`'s open voice socket on this page. Replays recent claims for its bot and the
 * last input time, so a reconnect between send and reply keeps the claim.
 * Returns the detach.
 */
export function attachSpeakerClaims(botId: string, send: (frame: Frame) => void): () => void {
  sockets.set(botId, send);
  const now = Date.now();
  prune(now);
  for (const s of sent) if (s.botId === botId) send({ type: "sent", message_id: s.id });
  if (avatarViews.has(botId)) send({ type: "avatar", open: true });
  if (lastInputAt > 0) report(now);
  return () => {
    if (sockets.get(botId) === send) sockets.delete(botId);
  };
}

/** The bot's own speech speed in a chat voice URL; left out, it speaks at the voice's. */
export const botSpeedQuery = (speed: number | null) => (speed === null ? "" : `&bot_speed=${speed}`);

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
  speed: number | null,
): WebSocket {
  const ws = new WebSocket(
    `${wsBase}/v1/tts/chat/turns` +
      `?bot_id=${encodeURIComponent(botId)}` +
      `&user_id=${encodeURIComponent(userId)}` +
      `&voice=${encodeURIComponent(voiceId)}` +
      botSpeedQuery(speed) +
      // TASK-3300/3794: the desktop avatar window speaks its bot's replies to
      // messages sent from the computer it runs on.
      (DESKTOP_AVATAR ? "&stage=1" : "") +
      browserQuery(),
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
  sentHere = null;
  sockets.clear();
  avatarViews.clear();
}
