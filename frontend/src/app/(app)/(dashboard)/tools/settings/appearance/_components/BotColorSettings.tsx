"use client";

import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { toolsApi } from "@/app/tools/api";
import ChatBubble from "@/lib/ChatBubble";
import { derivePalette, getPalette } from "@/lib/botColorUtils";
import { BOTS_QUERY_KEY, useBots, type BotRecord } from "@/lib/useBots";
import { useIdentityColorMap } from "@/lib/useIdentityColors";
import { createLatestValueSaver } from "@/lib/latestValueSaver";
import { cliPreviewColor, RICH_COLOR_NAMES, richColorHex } from "@/lib/richColorNames";
import { useUndoStep } from "@/lib/useUndoStep";
import { ColorControl, UndoButton } from "./ToolChipColorSettings";

const SAVE_DELAY_MS = 400;
const CLI_NAMES_LIST_ID = "rich-color-names";

type Field = "color" | "cli_color";
type RowStatus = { state: "saving" | "saved" | "error"; message?: string };

/** Apply a field to the cached bot list so every mounted avatar and bubble repaints now. */
function patchCachedBot(queryClient: ReturnType<typeof useQueryClient>, slug: string, field: Field, value: string | null) {
  queryClient.setQueryData<BotRecord[]>(BOTS_QUERY_KEY, (bots) =>
    bots?.map((bot) => (bot.slug === slug ? { ...bot, [field]: value } : bot)));
}

function CliColorControl({ bot, disabled, onChange }: {
  bot: BotRecord;
  disabled: boolean;
  onChange: (value: string | null) => void;
}) {
  const saved = bot.cli_color ?? "";
  const [draft, setDraft] = useState<string | null>(null);
  const startedFrom = useRef(saved);
  const text = draft ?? saved;
  const invalid = text.trim() !== "" && richColorHex(text) === null;
  const id = `bot-cli-color-${bot.slug}`;
  const step = useUndoStep<string>(`bot:${bot.slug}:cli_color`, bot.cli_color || null, onChange);
  const termColor = cliPreviewColor(invalid ? null : text, bot.color);

  return (
    <div className="min-w-0">
      <div className="mb-1 flex items-center gap-2">
        <label htmlFor={id} className="text-caption font-medium text-[var(--text-secondary)]">CLI color</label>
        <span className={saved ? "text-caption text-sky-200/70" : "text-caption text-[var(--text-muted)]"}>{saved ? "custom" : "from UI color"}</span>
      </div>
      <div className="flex flex-wrap items-start gap-2">
        <input
          id={id}
          type="text"
          list={CLI_NAMES_LIST_ID}
          value={text}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          placeholder="Not set"
          aria-invalid={invalid}
          aria-describedby={`${id}-help`}
          onFocus={() => { startedFrom.current = saved; setDraft(saved); }}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => {
            const typed = draft !== null && draft !== startedFrom.current;
            const next = text.trim().toLowerCase();
            setDraft(null);
            // Untouched: another window may have changed the color since.
            if (!typed || next === saved || (next && richColorHex(next) === null)) return;
            step.changeOnce(next || null);
          }}
          onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
          className="min-h-11 w-44 rounded-lg border border-[var(--border-default)] bg-[var(--surface-0)] px-2.5 py-1.5 font-mono text-body text-white placeholder:text-[var(--text-muted)] focus:border-[var(--focus-border)] focus:outline-none aria-[invalid=true]:border-rose-400/60"
        />
        <button
          type="button"
          disabled={disabled || !saved}
          onClick={() => step.changeOnce(null)}
          className="min-h-11 rounded-lg border border-[var(--border-default)] px-3 text-body text-[var(--text-primary)] hover:bg-white/[0.04] disabled:cursor-not-allowed disabled:opacity-50"
        >
          Clear
        </button>
        <UndoButton label="CLI color" step={{ ...step, undo: () => { setDraft(null); step.undo(); } }} />
      </div>
      <p id={`${id}-help`} className="mt-0.5 text-caption text-[var(--text-secondary)]">
        {invalid ? "Not a color name the CLI knows" : "A terminal color name, e.g. bright_cyan"}
      </p>
      {/* Terminal sample: the panel title and border the CLI draws for this bot. */}
      <div
        aria-label={`CLI preview for ${bot.name}`}
        className="mt-2 max-w-xs rounded-md border bg-black px-2.5 py-1.5 font-mono text-caption"
        style={{ borderColor: termColor }}
      >
        <span className="font-bold" style={{ color: termColor }}>{bot.name}</span>
        <span className="text-[var(--text-muted)]"> [{bot.agent_backend || "chat"}]</span>
      </div>
    </div>
  );
}

function BotColorRow({ bot, shownHex, named, status, onChange }: {
  bot: BotRecord;
  shownHex: string;
  named: string | null;
  status: RowStatus | undefined;
  onChange: (field: Field, value: string | null) => void;
}) {
  const palette = derivePalette(shownHex);
  const statusText = status?.state === "saving" ? "Saving…" : status?.state === "saved" ? "Saved"
    : status?.state === "error" ? `Not saved: ${status.message}` : null;

  return (
    <li className="grid gap-3 rounded-xl border border-sky-200/[0.1] bg-black/15 p-3">
      <div className="flex min-w-0 items-start gap-3">
        <BotAvatar avatar={bot.avatar} avatarRender={bot.avatar_render} palette={palette} size="row" />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-body font-medium text-[var(--text-primary)]">{bot.name}</span>
            <span className="font-mono text-caption text-[var(--text-muted)]">{bot.slug}</span>
            {statusText && (
              <span role="status" className={status?.state === "error" ? "text-caption text-rose-300" : "text-caption text-[var(--text-secondary)]"}>{statusText}</span>
            )}
          </div>
          <div inert className="mt-1.5 min-w-0">
            <ChatBubble role="assistant" palette={palette} compact content={`Hi, I'm ${bot.name}. This is how my replies look in chat.`} />
          </div>
        </div>
      </div>
      <div className="grid gap-3 @sm:grid-cols-2">
        <ColorControl
          id={`bot-ui-color-${bot.slug}`}
          undoId={`bot:${bot.slug}:color`}
          saved={bot.color?.trim() || null}
          label="UI color"
          shown={shownHex}
          custom={!named}
          defaultNote={named ? `named "${named}"` : undefined}
          disabled={false}
          onChange={(color) => onChange("color", color)}
        />
        <CliColorControl bot={bot} disabled={false} onChange={(value) => onChange("cli_color", value)} />
      </div>
    </li>
  );
}

/**
 * Bot colors (TASK-2028): every bot with its real avatar and chat bubble, a UI
 * color saved to the profile's `color` as a hex, and an optional CLI color name.
 * Edits repaint the cached bot list at once; the profile PATCH follows a short pause.
 */
export default function BotColorSettings() {
  const queryClient = useQueryClient();
  const { bots, isLoading, error } = useBots({ includeInactive: true });
  const colorMap = useIdentityColorMap();
  const [statuses, setStatuses] = useState<Record<string, RowStatus>>({});
  // One write per bot+field at a time; only the newest choice is applied or reported.
  const saverRef = useRef<ReturnType<typeof createLatestValueSaver<string | null, BotRecord>> | null>(null);
  if (saverRef.current === null) {
    const split = (key: string) => key.split(":") as [string, Field];
    saverRef.current = createLatestValueSaver<string | null, BotRecord>({
      delayMs: SAVE_DELAY_MS,
      save: (key, value) => { const [slug, field] = split(key); return toolsApi.patchBotProfile(slug, { [field]: value }) as Promise<BotRecord>; },
      onSaving: (key) => setStatuses((s) => ({ ...s, [split(key)[0]]: { state: "saving" } })),
      onSaved: (key, _value, saved) => {
        const [slug, field] = split(key);
        patchCachedBot(queryClient, slug, field, (saved as unknown as Record<string, unknown>)[field] as string | null ?? null);
        setStatuses((s) => ({ ...s, [slug]: { state: "saved" } }));
      },
      onError: (key, err) => {
        setStatuses((s) => ({ ...s, [split(key)[0]]: { state: "error", message: err instanceof Error ? err.message : "Save failed" } }));
        void queryClient.invalidateQueries({ queryKey: BOTS_QUERY_KEY });
      },
    });
  }

  // Leaving the page mid-pause saves pending edits right away.
  useEffect(() => () => saverRef.current?.flushAll(), []);

  const change = (slug: string, field: Field, value: string | null) => {
    patchCachedBot(queryClient, slug, field, value);
    saverRef.current?.change(`${slug}:${field}`, value);
  };

  if (isLoading) return <p className="text-caption text-[var(--text-secondary)]">Loading bots…</p>;
  if (error && bots.length === 0) return <p role="alert" className="text-caption text-rose-300">Couldn&apos;t load bots.</p>;

  return (
    <div>
      <datalist id={CLI_NAMES_LIST_ID}>
        {RICH_COLOR_NAMES.map(([name]) => <option key={name} value={name} />)}
      </datalist>
      <ul className="grid gap-2 @[56rem]:grid-cols-2 @[80rem]:grid-cols-3">
        {bots.map((bot) => {
          const color = bot.color?.trim() ?? "";
          const named = color && !/^#[0-9a-f]{6}$/i.test(color) ? color : null;
          return (
            <BotColorRow
              key={bot.slug}
              bot={bot}
              shownHex={getPalette(colorMap, color).hex}
              named={named}
              status={statuses[bot.slug]}
              onChange={(field, value) => change(bot.slug, field, value)}
            />
          );
        })}
      </ul>
    </div>
  );
}
