"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Shrink } from "lucide-react";
import React, { useEffect, useId, useRef, useState } from "react";

import {
  COMPACT_SIZE_KEY, compactSizeField, compactSizeSetting, useCompactSize,
} from "@/app/(app)/(dashboard)/tools/bots/_lib/compactSize";
import { endpointScopeFor } from "@/app/models/endpointOptions";
import { clearRuntimeSetting, saveRuntimeSetting, useRuntimeSettings, type SettingsScope } from "@/app/tools/runtimeSettings";
import { notify } from "@/lib/notifications/notify";
import { notifyActionFailure } from "@/lib/notifications/notifyRequestFailure";
import { useBotBySlug } from "@/lib/useBots";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { useHoldMenuLayout } from "./AnchoredChatActionsPanel";

const FAILED = "Couldn't save the compact size";

/** An agent bot's own compact size: the Model page's field and rules, saved on Enter, on leaving the field or on closing the menu. */
function CompactSizeControl({ botSlug }: { botSlug: string }): React.ReactElement | null {
  const { bot } = useBotBySlug(botSlug);
  const isAdmin = useIsAdmin();
  const queryClient = useQueryClient();
  const id = useId();
  const agent = endpointScopeFor(bot?.agent_backend).kind === "agent";
  const scope: SettingsScope = { type: "bot", slug: botSlug };
  const settings = useRuntimeSettings(scope, { enabled: agent });
  const saved = compactSizeField(settings.data?.settings);
  /** What is typed but not saved yet; null shows the saved size. */
  const [draft, setDraft] = useState<string | null>(null);
  const unsaved = useRef<string | null>(null);
  const compact = useCompactSize({
    agent_backend: bot?.agent_backend || "default",
    endpoint_id: bot?.endpoint_id ?? null,
    agent_compact_size: draft ?? saved,
  });
  useHoldMenuLayout(draft !== null);

  const save = async (closing: boolean) => {
    const typed = unsaved.current;
    if (typed === null) return;
    const done = () => setDraft((current) => (current === typed ? null : current));
    if (typed === saved) {
      unsaved.current = null;
      done();
      return;
    }
    let size: number | null;
    try {
      size = compactSizeSetting(typed, compact.endpoint);
    } catch (error) {
      // The row already says why; once the menu closes, only a toast can.
      if (closing) notify.error(`${FAILED}: ${(error as Error).message}`);
      return;
    }
    unsaved.current = null;
    try {
      if (size === null) await clearRuntimeSetting(queryClient, scope, COMPACT_SIZE_KEY);
      else await saveRuntimeSetting(queryClient, scope, COMPACT_SIZE_KEY, size);
    } catch (error) {
      notifyActionFailure(error, FAILED);
    }
    done();
  };
  // Closing the menu removes a focused field, and React sends no blur then.
  const latestSave = useRef(save);
  useEffect(() => { latestSave.current = save; });
  useEffect(() => () => { void latestSave.current(true); }, []);

  if (!agent) return null;

  const loaded = !!settings.data;
  const hint = settings.isError ? "Couldn't load this bot's compact size." : compact.issue ?? compact.note;
  return (
    <div className="grid min-h-11 grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-2.5 border-t border-white/5 px-3 py-1.5 text-caption">
      <Shrink aria-hidden="true" className="h-4 w-4 text-white/75" />
      {isAdmin ? <>
        <label htmlFor={id} className="text-white/85">Compact size</label>
        <input
          id={id}
          inputMode="numeric"
          enterKeyHint="done"
          autoComplete="off"
          value={draft ?? saved}
          placeholder={compact.placeholder}
          disabled={!loaded}
          aria-invalid={compact.issue ? true : undefined}
          aria-describedby={`${id}-hint`}
          onChange={(event) => {
            unsaved.current = event.target.value;
            setDraft(event.target.value);
          }}
          onBlur={() => void save(false)}
          onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }}
          className="h-7 w-24 pointer-coarse:h-11 rounded-md border border-white/10 bg-white/[0.04] px-2 text-right tabular-nums text-white/85 placeholder:text-white/45 focus:border-cyan-500/40 focus:outline-none disabled:opacity-45"
        />
        <p id={`${id}-hint`} className={`col-span-2 col-start-2 leading-snug ${settings.isError || compact.issue ? "text-amber-200" : "text-white/45"}`}>{hint}</p>
      </> : <>
        <span className="text-white/85">Compact size</span>
        <span className="text-white/55">{loaded ? compact.shown : settings.isError ? "Couldn't be loaded" : "…"}</span>
      </>}
    </div>
  );
}

export default React.memo(CompactSizeControl);
