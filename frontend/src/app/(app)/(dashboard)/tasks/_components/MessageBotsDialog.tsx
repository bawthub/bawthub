"use client";

import clsx from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";
import { FanoutReceipt } from "./FanoutReceipt";
import { Check, Loader2, Send, Users, X } from "lucide-react";
import { BotChip } from "../../../../chat/BotChip";
import { useBotColors } from "../../../../chat/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { isWorkEligibleBot } from "@/lib/botTags";
import { isAgentBot, useBots } from "@/lib/useBots";
import { randomUuid } from "@/lib/randomUuid";
import { EditorDialog } from "@/lib/ui";
import { useAppStore } from "../../../../useAppStore";
import { useStreamingBotIds } from "../../../../chat/stream/useStreamingBotIds";
import {
  FANOUT_MODES, MESSAGE_BOTS_ENDPOINT, buildFanoutRequest, fanoutErrorMessage, hasRefusals,
  parseFanoutResult, resolveTargets, settleOutcomes,
  type DeliveryOutcome, type FanoutMode, type FanoutResult,
} from "./messageBots";

type SendState =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "done"; result: FanoutResult; mode: FanoutMode; outcomes: Record<string, DeliveryOutcome>; settling: boolean; skipped: string[] }
  | { kind: "error"; message: string };

/**
 * TASK-1431 S5: send one message to several agent bots through the batch
 * delivery route. Every refusal is listed with its reason; nothing is hidden.
 * No hold-bypass: that waits for a user principal (TASK-1420).
 */
export default function MessageBotsDialog({ initialMessage = "", onClose }: { initialMessage?: string; onClose: () => void }) {
  const userId = useAppStore((state) => state.selectedUser);
  const { bots } = useBots();
  const colors = useBotColors();
  const agents = useMemo(() => bots.filter((bot) => isAgentBot(bot) && isWorkEligibleBot(bot)), [bots]);
  const bySlug = useMemo(() => new Map(bots.map((bot) => [bot.slug, bot])), [bots]);

  const [allAgents, setAllAgents] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [mode, setMode] = useState<FanoutMode>("steer_or_idle");
  const [message, setMessage] = useState(initialMessage);
  // The idempotency key is this id plus a fingerprint of what is sent, so a
  // retry can't double-send and an edit is never a replay.
  const [composeId, setComposeId] = useState(randomUuid);
  const [state, setState] = useState<SendState>({ kind: "idle" });
  // Stops the read-back loop once the dialog is gone.
  const closed = useRef({ aborted: false });
  useEffect(() => () => { closed.current.aborted = true; }, []);

  // Same in-turn source as the bot rail.
  const inTurn = useStreamingBotIds();
  const agentSlugs = useMemo(() => agents.map((bot) => bot.slug), [agents]);
  const plan = useMemo(
    () => resolveTargets({ allAgents, picked, agentSlugs, mode, inTurn }),
    [allAgents, picked, agentSlugs, mode, inTurn],
  );

  const sending = state.kind === "sending";
  const targetCount = plan.targets?.kind === "bots" ? plan.targets.bots.length : plan.targets ? agents.length : 0;
  const canSend = !sending && Boolean(userId.trim()) && Boolean(message.trim()) && plan.targets !== null;

  const chip = (slug: string, size: "sm" | "md" = "sm") => {
    const bot = bySlug.get(slug);
    return (
      <BotChip
        name={bot?.name ?? slug}
        avatar={bot?.avatar}
        palette={getPalette(colors, bot?.color)}
        size={size}
        variant="plain"
        inTurn={inTurn.has(slug)}
      />
    );
  };

  const toggle = (slug: string) => {
    setPicked((current) => {
      const next = new Set(current);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  };

  const send = async () => {
    let body;
    try {
      body = buildFanoutRequest({
        userId, message, mode, composeId,
        targets: plan.targets ?? { kind: "bots", bots: [] },
      });
    } catch (error) {
      setState({ kind: "error", message: error instanceof Error ? error.message : String(error) });
      return;
    }
    setState({ kind: "sending" });
    try {
      const response = await fetch(MESSAGE_BOTS_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (response.ok || hasRefusals(payload)) {
        const result = parseFanoutResult(payload);
        setState({ kind: "done", result, mode, outcomes: {}, settling: true, skipped: plan.skipped });
        setComposeId(randomUuid());
        // The POST body is the insert snapshot; read each row back so the
        // receipt says what really happened (steered, skipped, waiting...).
        const update = (outcomes: Record<string, DeliveryOutcome>, settling: boolean) => setState((current) =>
          current.kind === "done" && current.result === result ? { ...current, outcomes, settling } : current);
        const final = await settleOutcomes(result.deliveries, mode, (o) => update(o, true), { signal: closed.current });
        update(final, false);
        return;
      }
      setState({ kind: "error", message: fanoutErrorMessage(response.status, payload) });
    } catch (error) {
      setState({ kind: "error", message: `Send failed: ${error instanceof Error ? error.message : String(error)}` });
    }
  };

  const composeAnother = () => {
    setMessage("");
    setState({ kind: "idle" });
  };

  return (
    <EditorDialog
      label="Message bots"
      size="form"
      onClose={onClose}
      closeDisabled={sending}
      header={
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Users className="h-4 w-4 text-sky-300" />
          <h3 className="min-w-0 flex-1 text-body font-semibold text-white">Message bots</h3>
          <button type="button" onClick={onClose} disabled={sending} aria-label="Close" className="min-h-11 min-w-11 text-white/60 hover:text-white disabled:opacity-40">
            <X className="mx-auto h-4 w-4" />
          </button>
        </div>
      }
      footer={
        state.kind === "done" ? (
          <div className="ml-auto flex items-center gap-2">
            <button type="button" onClick={composeAnother} className="min-h-11 rounded-lg border border-white/10 px-3 py-1.5 text-caption text-white/70 hover:text-white">
              Send another
            </button>
            <button type="button" onClick={onClose} className="min-h-11 rounded-lg bg-white/10 px-3 py-1.5 text-caption font-medium text-white hover:bg-white/15">
              Done
            </button>
          </div>
        ) : (
          <>
            {!userId.trim() && <span className="mr-auto text-caption text-amber-300/80">Select a user first.</span>}
            <div className="ml-auto flex items-center gap-2">
              <button type="button" onClick={onClose} disabled={sending} className="min-h-11 rounded-lg border border-white/10 px-3 py-1.5 text-caption text-white/60 hover:text-white disabled:opacity-40">
                Cancel
              </button>
              <button
                type="button"
                disabled={!canSend}
                onClick={send}
                className={clsx(
                  "flex min-h-11 items-center gap-1.5 rounded-lg px-3 py-1.5 text-caption font-medium",
                  canSend ? "bg-sky-600/85 text-white hover:bg-sky-600" : "cursor-not-allowed bg-white/10 text-white/35",
                )}
              >
                {sending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
                {targetCount > 0 ? `Send to ${plan.targets?.kind === "all_agents" ? "all agents" : `${targetCount} bot${targetCount === 1 ? "" : "s"}`}` : "Send"}
              </button>
            </div>
          </>
        )
      }
    >
      {state.kind === "done" ? (
        <FanoutReceipt result={state.result} outcomes={state.outcomes} settling={state.settling} skipped={state.skipped} chip={chip} />
      ) : (
        <div className="space-y-5">
          <fieldset className="space-y-2" disabled={sending}>
            <legend className="mb-2 text-caption font-medium text-white/70">To</legend>
            <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-white/8 px-3 text-body text-white/85 hover:bg-white/[0.04]">
              <input type="checkbox" checked={allAgents} onChange={(event) => setAllAgents(event.target.checked)} className="h-4 w-4 accent-sky-500" />
              All agent bots
              <span className="text-caption text-white/40">({agents.length})</span>
            </label>
            {!allAgents && (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {agents.map((bot) => {
                  const on = picked.has(bot.slug);
                  return (
                    <button
                      key={bot.slug}
                      type="button"
                      aria-pressed={on}
                      onClick={() => toggle(bot.slug)}
                      className={clsx(
                        "flex min-h-11 items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-left transition-colors",
                        on ? "border-sky-400/40 bg-sky-500/10" : "border-white/8 hover:bg-white/[0.04]",
                      )}
                    >
                      {chip(bot.slug, "md")}
                      <Check className={clsx("h-4 w-4 shrink-0", on ? "text-sky-300" : "text-transparent")} />
                    </button>
                  );
                })}
              </div>
            )}
          </fieldset>

          <fieldset className="space-y-2" disabled={sending}>
            <legend className="mb-2 text-caption font-medium text-white/70">Deliver</legend>
            <div role="radiogroup" aria-label="Delivery mode" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {FANOUT_MODES.map((option) => {
                const on = mode === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => setMode(option.value)}
                    className={clsx(
                      "min-h-11 rounded-lg border px-3 py-2 text-left transition-colors",
                      on ? "border-sky-400/40 bg-sky-500/10" : "border-white/8 hover:bg-white/[0.04]",
                    )}
                  >
                    <div className="text-body font-medium text-white/90">{option.label}</div>
                    <div className="mt-0.5 text-caption leading-snug text-white/50">{option.detail}</div>
                  </button>
                );
              })}
            </div>
            {mode === "steer_only" && (allAgents || picked.size > 0) && (
              <p className="text-caption text-white/60" aria-live="polite">
                {plan.targets
                  ? `${targetCount} in a turn now${plan.skipped.length ? `; ${plan.skipped.length} not in a turn and won't be sent` : ""}.`
                  : "None of these bots is in a turn right now, so there's nothing to steer."}
              </p>
            )}
          </fieldset>

          <div className="space-y-2">
            <label htmlFor="message-bots-text" className="text-caption font-medium text-white/70">Message</label>
            <textarea
              id="message-bots-text"
              value={message}
              onChange={(event) => setMessage(event.target.value)}
              disabled={sending}
              rows={6}
              className="w-full resize-y rounded-lg border border-white/10 bg-slate-950/60 px-3 py-2 text-reading text-white/90 placeholder:text-white/25 focus:border-sky-400/50 focus:outline-none sm:text-body"
              placeholder="What should they all hear?"
            />
          </div>

          {state.kind === "error" && (
            <p role="alert" className="rounded-lg border border-red-400/30 bg-red-500/10 px-3 py-2 text-body text-red-200">{state.message}</p>
          )}
        </div>
      )}
    </EditorDialog>
  );
}
