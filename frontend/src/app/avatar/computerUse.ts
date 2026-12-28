import { useEffect } from "react";
import { desktopInvoke, type TauriInvoke } from "@/lib/desktopMode";
import { onAppEvent } from "@/lib/appEvents";

/*
 * TASK-3790: passes a bot's `computer_use` request to the desktop app and the
 * outcome back. The app decides (desktop/avatar-overlay/src-tauri/src/control):
 * its switch, banner and Stop are native windows this page can't reach.
 */

export interface ComputerUseEvent {
  _type: "computer_use";
  request_id: string;
  bot_id: string;
  action: { kind: string } & Record<string, unknown>;
  /** The computer the bot is working on; null for any. */
  computer: string | null;
  ts: number;
  expires_in: number;
}

export interface ComputerReady {
  computer: string;
  on: boolean;
}

export type ComputerReply = { status: "claimed" | "off" | "done" | "refused" } & Record<string, unknown>;

export function parseComputerUse(detail: unknown): ComputerUseEvent | null {
  const e = detail as Partial<ComputerUseEvent> | null;
  return e && e._type === "computer_use" && typeof e.request_id === "string" && typeof e.bot_id === "string"
    && typeof e.action?.kind === "string" && typeof e.ts === "number" && typeof e.expires_in === "number"
    ? e as ComputerUseEvent : null;
}

/** Null in a browser and in apps from before bot control. */
export async function computerReady(invoke: TauriInvoke | null = desktopInvoke()): Promise<ComputerReady | null> {
  const r = await invoke?.("control_ready").catch(() => null) as Partial<ComputerReady> | null | undefined;
  return typeof r?.computer === "string" && typeof r.on === "boolean" ? { computer: r.computer, on: r.on } : null;
}

/** Open the app's own switch window; only the user can press it. */
export function openComputerSwitch(): void {
  void desktopInvoke()?.("control_open").catch(() => {});
}

/**
 * Run one request. The action happens only once the server has given it to
 * this window, so a replayed event, or a second window, does nothing.
 */
export async function runComputerUse(
  event: ComputerUseEvent,
  invoke: TauriInvoke,
  reply: (body: ComputerReply) => Promise<boolean>,
  nowMs = Date.now(),
): Promise<void> {
  if (nowMs / 1000 - event.ts > event.expires_in) return;
  const ready = await computerReady(invoke);
  if (!ready) return;
  const { computer } = ready;
  if (event.computer && event.computer.toLowerCase() !== computer.toLowerCase()) return;
  if (!ready.on) {
    await reply({ status: "off", computer });
    return;
  }
  if (!(await reply({ status: "claimed", computer }))) return;
  const answer = await invoke("control_act", { request: event.request_id, bot: event.bot_id, action: event.action })
    .catch((e) => ({ status: "refused", computer, message: String(e).slice(0, 300) })) as ComputerReply;
  // After a refusal, say whether Stop caused it: that frees the computer for other bots.
  const on = answer.status === "refused" ? (await computerReady(invoke))?.on : undefined;
  await reply(on === undefined ? answer : { ...answer, on });
}

async function postReply(event: ComputerUseEvent, claim: string, body: ComputerReply): Promise<boolean> {
  try {
    const response = await fetch(`/api/chat/proxy/v1/ui/computer/${encodeURIComponent(event.request_id)}/reply`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...body, bot_id: event.bot_id, claim }),
    });
    return response.ok;
  } catch {
    return false;
  }
}

/** Answer bots' requests while the desktop window is open. */
export function useComputerUse(): void {
  useEffect(() => {
    const invoke = desktopInvoke();
    if (!invoke) return;
    const claim = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
    return onAppEvent("app:computer-use", (detail) => {
      const event = parseComputerUse(detail);
      if (event) void runComputerUse(event, invoke, (body) => postReply(event, claim, body));
    });
  }, []);
}
