/**
 * TASK-3794: this page's connection to the other windows on its computer, so
 * the browser and the desktop avatar share one call. Mounted once by the app
 * layout; it renders nothing. The rules are in callWindowLink.ts. The windows
 * also take turns reading replies aloud over it (speechTurn.ts).
 */
import { useEffect } from "react";
import { DESKTOP_AVATAR, desktopChooseBot } from "@/lib/desktopMode";
import { stopPlaybackForCall } from "../chat/voice/stopPlaybackForCall";
import { inNativeShell } from "@/lib/nativeShell";
import { notify } from "@/lib/notifications/notify";
import { useAppStore } from "@/lib/useAppStore";
import { toWsUrl, useBackendServerUrl } from "../useBackendServerUrl";
import { useVoiceConfigured } from "../VoiceCapability";
import { useVoiceCallControls } from "../voiceCallControls";
import { showCallMoved } from "../callSwitch";
import { cancelCappedFrame, requestCappedFrame } from "@/lib/cappedFrame";
import { reportBotInUse } from "./botInUse";
import { createMouseTrail } from "./mouseTrail";
import { browserQuery, PAGE_ID } from "./pageId";
import { CLIENT_SILENCE_MS, createCallWindowLink, type Frame } from "./callWindowLink";
import { openSpeechTurn } from "./speechTurn";

const RETRY_MIN_MS = 1_000;
const RETRY_MAX_MS = 30_000;
const LEVEL_EVERY_MS = 100;

/** The avatar runs on desktops only, so a phone has no window to share a call with. */
function onAPhone(): boolean {
  return inNativeShell() || /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

function connect(url: string): () => void {
  let socket: WebSocket | null = null;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let silence: ReturnType<typeof setTimeout> | undefined;
  let retryMs = RETRY_MIN_MS;
  let closed = false;

  const send = (frame: Frame) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
  };
  const speech = openSpeechTurn(send);
  const mouse = createMouseTrail(send);
  const link = createCallWindowLink({
    avatar: DESKTOP_AVATAR,
    send,
    chooseBot: desktopChooseBot,
    callMoved: showCallMoved,
    notice: (message) => notify.warning(message, { durationMs: 30_000, source: "voice" }),
    silence: stopPlaybackForCall,
  });

  const lost = (ws: WebSocket) => {
    if (socket !== ws) return;
    socket = null;
    clearTimeout(silence);
    ws.close();
    link.disconnected();
    speech.offline();
    mouse.stop();
    if (closed) return;
    retry = setTimeout(open, retryMs);
    retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
  };

  function open() {
    const ws = new WebSocket(url);
    socket = ws;
    const heard = () => {
      clearTimeout(silence);
      silence = setTimeout(() => lost(ws), CLIENT_SILENCE_MS);
    };
    ws.onopen = () => {
      retryMs = RETRY_MIN_MS;
      heard();
      link.connected();
    };
    ws.onmessage = (event) => {
      if (socket !== ws) return;
      heard();
      const msg = JSON.parse(String(event.data)) as Frame;
      if (msg.type === "ping") ws.send('{"type":"pong"}');
      else if (!speech.receive(msg) && !mouse.receive(msg)) link.receive(msg);
    };
    ws.onclose = () => lost(ws);
  }
  open();

  // The mic level lights the Mute button in the window that shows the call.
  let frame = 0;
  let sentAt = 0;
  let sentLevel = 0;
  const reportLevel = (now: number) => {
    frame = requestCappedFrame(reportLevel);
    if (now - sentAt < LEVEL_EVERY_MS || !link.running()) return;
    sentAt = now;
    const level = Math.round((useVoiceCallControls.getState().localControls?.micLevel() ?? 0) * 20) / 20;
    if (level === sentLevel) return;
    sentLevel = level;
    send({ type: "level", level });
  };
  if (DESKTOP_AVATAR) frame = requestCappedFrame(reportLevel);
  const stopReporting = DESKTOP_AVATAR ? null : reportBotInUse((bot) => send({ type: "using", bot_id: bot }));

  return () => {
    closed = true;
    stopReporting?.();
    clearTimeout(retry);
    clearTimeout(silence);
    cancelCappedFrame(frame);
    link.dispose();
    speech.close();
    mouse.stop();
    socket?.close();
    socket = null;
  };
}

export default function CallWindows() {
  const userId = useAppStore((s) => s.selectedUser);
  const backendServerUrl = useBackendServerUrl();
  const voice = useVoiceConfigured();
  useEffect(() => {
    if (!userId || !backendServerUrl || !voice || onAPhone()) return;
    return connect(
      `${toWsUrl(backendServerUrl)}/v1/calls/windows?user_id=${encodeURIComponent(userId)}` +
        (DESKTOP_AVATAR ? "&stage=1" : "") + browserQuery() + `&page=${PAGE_ID}`,
    );
  }, [userId, backendServerUrl, voice]);
  return null;
}
