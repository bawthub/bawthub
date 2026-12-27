"use client";

import { useState, useRef, useEffect, useCallback, useMemo, useId } from "react";
import { X, Loader2, ChevronDown } from "lucide-react";
import { Button, PopupShell, Textarea, Notice } from "@/lib/ui";
import { isAgentBot, useBots } from "@/lib/useBots";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useBotListMessage } from "@/lib/bots/useBotListMessage";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import { useOverlayEscape } from "@/lib/ui/useOverlayEscape";
import { useKeepTextWhenDeleted } from "@/lib/unsavedText";

export interface DispatchNoteDialogProps {
  mode: "plan" | "execute" | "request";
  taskShortId?: string;
  subject?: string;
  dispatching?: boolean;
  defaultBotId?: string | null;
  showBotPicker?: boolean;
  error?: string | null;
  onConfirm: (note: string, botOverride?: string, clearContext?: boolean) => void;
  onCancel: () => void;
}

const MODE_LABELS = {
  plan: "Plan",
  execute: "Execute",
  request: "Send request",
} as const;

export default function DispatchNoteDialog({
  mode,
  taskShortId,
  subject,
  dispatching = false,
  defaultBotId,
  showBotPicker,
  error,
  onConfirm,
  onCancel,
}: DispatchNoteDialogProps) {
  const [note, setNote] = useState("");
  useKeepTextWhenDeleted(note);
  const [clearContext, setClearContext] = useState(false);
  const [selectedBotSlug, setSelectedBotSlug] = useState(defaultBotId ?? "");
  const [botPickerOpen, setBotPickerOpen] = useState(false);
  useOverlayEscape(botPickerOpen, () => setBotPickerOpen(false));
  const { bots } = useBots();
  const noAgentsMessage = useBotListMessage("No agent bots available");
  const colorMap = useBotColors();

  const agents = useMemo(
    () => bots.filter(isAgentBot),
    [bots],
  );

  const [prevDefaultBotId, setPrevDefaultBotId] = useState(defaultBotId);
  if (prevDefaultBotId !== defaultBotId) {
    setPrevDefaultBotId(defaultBotId);
    setSelectedBotSlug(defaultBotId ?? "");
  }

  const selectedBot = agents.find((bot) => bot.slug === selectedBotSlug) ?? null;
  const selectedPalette = selectedBot ? getPalette(colorMap, selectedBot.color) : null;
  const botPickerVisible = showBotPicker ?? (mode === "plan" || mode === "request");
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();

  const modeLabel = MODE_LABELS[mode];
  const title = subject
    ? `${modeLabel} — ${subject}`
    : taskShortId
      ? `${modeLabel} ${taskShortId}`
      : modeLabel;
  const botOverride = selectedBotSlug && selectedBotSlug !== defaultBotId
    ? selectedBotSlug
    : undefined;
  const canConfirm = !dispatching && (!botPickerVisible || !!selectedBot);

  useEffect(() => {
    const timer = setTimeout(() => textareaRef.current?.focus(), 80);
    return () => clearTimeout(timer);
  }, []);

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent) => {
      if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && canConfirm) {
        event.preventDefault();
        onConfirm(note, botOverride, clearContext || undefined);
      }
    },
    [note, botOverride, clearContext, canConfirm, onConfirm],
  );

  return (
    <PopupShell labelledBy={titleId} onClose={onCancel} closeDisabled={dispatching} keyboardViewport
      onKeyDown={handleKeyDown} panelClassName="!bg-slate-950/95">
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 px-5 py-3">
          <div className="min-w-0">
            <h2 id={titleId} className="truncate text-body font-semibold text-white">
              {title}
            </h2>
            <p className="mt-0.5 text-caption text-white/45">
              Confirm the recipient and optionally add instructions.
            </p>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={dispatching}
            aria-label="Close dispatch dialog"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-white/10 text-white/60 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:opacity-30"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 space-y-4 overflow-y-auto px-5 py-4">
          {botPickerVisible && (
            <div className="space-y-1.5">
              <span className="block text-caption font-medium text-white/70">Send to</span>
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setBotPickerOpen((open) => !open)}
                  disabled={dispatching || agents.length === 0}
                  aria-haspopup="listbox"
                  aria-expanded={botPickerOpen}
                  className="flex min-h-11 w-full items-center gap-2 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-left transition hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:opacity-50"
                >
                  {selectedBot && selectedPalette ? (
                    <>
                      <BotAvatar avatar={selectedBot.avatar} palette={selectedPalette} size="sm" />
                      <span className="flex-1 truncate text-body font-medium text-white/85">{selectedBot.name}</span>
                      <span className="text-caption text-white/35">@{selectedBot.slug}</span>
                    </>
                  ) : (
                    <span className="flex-1 text-body text-white/40">
                      {agents.length === 0 ? noAgentsMessage : "Select agent…"}
                    </span>
                  )}
                  <ChevronDown className={`h-4 w-4 text-white/35 transition-transform ${botPickerOpen ? "rotate-180" : ""}`} />
                </button>

                {botPickerOpen && (
                  <div
                    role="listbox"
                    aria-label="Agent recipient"
                    className="absolute left-0 right-0 top-full z-10 mt-1 max-h-52 overflow-y-auto rounded-xl border border-white/15 bg-slate-950 shadow-2xl"
                  >
                    {agents.map((bot) => {
                      const palette = getPalette(colorMap, bot.color);
                      const isSelected = bot.slug === selectedBotSlug;
                      const isDefault = bot.slug === defaultBotId;
                      return (
                        <button
                          key={bot.slug}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onClick={() => {
                            setSelectedBotSlug(bot.slug);
                            setBotPickerOpen(false);
                          }}
                          className={`flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left transition hover:bg-white/[0.08] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-400/70 ${isSelected ? "bg-white/[0.06]" : ""}`}
                        >
                          <BotAvatar avatar={bot.avatar} palette={palette} size="sm" />
                          <span
                            className="min-w-0 flex-1 truncate text-body font-medium"
                            style={{ color: isSelected ? palette.textColor : "rgba(255,255,255,0.7)" }}
                          >
                            {bot.name}
                          </span>
                          <span className="text-caption text-white/30">@{bot.slug}</span>
                          {isDefault && (
                            <span className="rounded-full border border-violet-400/25 bg-violet-500/15 px-1.5 py-0.5 text-caption font-semibold uppercase tracking-wider text-violet-300">
                              suggested
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor={`${titleId}-note`} className="block text-caption font-medium text-white/70">
              Additional message <span className="font-normal text-white/35">(optional)</span>
            </label>
            <Textarea
              id={`${titleId}-note`}
              ref={textareaRef}
              autoGrow
              minRows={3}
              maxRows={8}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              disabled={dispatching}
              placeholder="Extra instructions for the bot…"
              className="!rounded-xl !border-white/10 !bg-white/5 !px-3.5 !py-2.5 placeholder-white/30 focus:!border-white/25 focus:!ring-1 focus:!ring-white/15 disabled:opacity-50"
            />
          </div>

          <label className="flex min-h-11 cursor-pointer items-center gap-2.5 rounded-xl border border-cyan-400/20 bg-cyan-500/5 px-3 py-2 transition hover:bg-cyan-500/10">
            <input
              type="checkbox"
              checked={clearContext}
              onChange={(event) => setClearContext(event.target.checked)}
              disabled={dispatching}
              className="h-4 w-4 cursor-pointer rounded border-cyan-400/30 bg-cyan-500/10 checked:bg-cyan-500/30"
            />
            <span className="min-w-0">
              <span className="block text-caption font-medium text-cyan-100">Reset context first</span>
              <span className="block text-caption leading-4 text-cyan-100/50">
                Wait for any active turn, then start this request in fresh context.
              </span>
            </span>
          </label>

          {error && (
            <Notice tone="error" size="sm">
              {error}
            </Notice>
          )}
        </div>

        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-white/10 px-5 py-3">
          <Button type="button" onClick={onCancel} disabled={dispatching} className="min-h-11">
            Cancel
          </Button>
          {/* Primary keeps its per-mode colour (plan violet, execute emerald, other sky); Button has no violet variant. */}
          <button
            type="button"
            onClick={() => onConfirm(note, botOverride, clearContext || undefined)}
            disabled={!canConfirm}
            className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-4 text-caption font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 disabled:cursor-not-allowed disabled:opacity-30 ${
              mode === "plan"
                ? "border-violet-400/35 bg-violet-500/15 text-violet-200 hover:bg-violet-500/25"
                : mode === "execute"
                  ? "border-emerald-400/35 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25"
                  : "border-sky-400/35 bg-sky-500/15 text-sky-100 hover:bg-sky-500/25"
            }`}
          >
            {dispatching ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Sending…
              </>
            ) : (
              <>{modeLabel} ▸</>
            )}
          </button>
        </div>
    </PopupShell>
  );
}
