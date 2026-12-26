"use client";

import { useState, type RefObject } from "react";
import { SegmentedControl } from "@/lib/ui/SegmentedControl";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { notify } from "@/lib/notifications/notify";
import { useChatUiStore } from "../useChatUiStore";
import { endSide, hasLaneDraft, laneKey, useHasLaneDraft, useSideChats, type ChatLane } from "./sideChatStore";
import type { SideChatView } from "./useSideChat";

const DESTINATIONS = [{ key: "main", label: "Main" }, { key: "side", label: "Side chat" }] as const;
const ACTION = "min-h-11 rounded-md px-2 text-caption hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-wait disabled:opacity-50";

/**
 * Who the message box writes to while a side chat is open (TASK-3888). Only a
 * press here moves the destination; each chat keeps its own draft.
 */
export function SideChatStrip({ botId, userId, view, textareaRef }: {
  botId: string;
  userId: string;
  view: SideChatView;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [ending, setEnding] = useState(false);
  const sideKey = laneKey(botId, "side");
  const drafted = useHasLaneDraft(sideKey);
  const setTarget = (lane: ChatLane) => { setConfirming(false); useSideChats.getState().setTarget(botId, lane); };

  const end = async (discard: boolean) => {
    if (view.sideReplying) {
      notify.warning("Side chat is still replying. Wait for it to finish, or select Side chat and stop that reply.", { dedupeKey: `side-end:${botId}` });
      return;
    }
    if (!discard && hasLaneDraft(sideKey)) { setConfirming(true); return; }
    setEnding(true);
    try {
      await endSide(botId, userId);
      const drafts = useChatUiStore.getState();
      drafts.setDraft(sideKey, "");
      drafts.setImages(sideKey, () => []);
      setConfirming(false);
      textareaRef.current?.focus();
    } catch (error) {
      if (!serverErrorAlreadyShown(error)) notify.error(`Couldn't end the side chat. ${error instanceof Error ? error.message : ""}`.trim(), { dedupeKey: `side-end:${botId}` });
    } finally {
      setEnding(false);
    }
  };

  return (
    <>
      {confirming && view.side && (
        <div role="alertdialog" aria-label="Discard the unsent side draft?"
          className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-white/10 bg-slate-900 px-3 py-2 text-caption text-white/85">
          <span>Discard the unsent side draft?</span>
          {/* One group, so a narrow screen moves both choices to their own line. */}
          <span className="ml-auto flex items-center gap-2">
            <button type="button" autoFocus className={`${ACTION} text-white/80`}
              onClick={() => { setTarget("side"); textareaRef.current?.focus(); }}>Keep writing</button>
            <button type="button" disabled={ending} className={`${ACTION} text-red-300`} onClick={() => void end(true)}>Discard and end</button>
          </span>
        </div>
      )}
      <div data-side-chat-strip
        className="mb-1.5 flex min-h-8 flex-wrap items-center gap-x-2 gap-y-1 rounded-xl border border-white/10 bg-slate-900/70 px-2.5 py-1 text-caption text-white/60 backdrop-blur-md">
        {view.starting ? <span role="status">Starting side chat…</span>
          : view.side ? (
            <>
              <span className="text-white/65">To</span>
              <SegmentedControl<ChatLane> label="Send to" items={DESTINATIONS} value={view.lane} onChange={setTarget} />
              {/* Why Send is off while the next message is typed. Always here, so nothing moves. */}
              <span role="status" className="min-w-0 flex-1 truncate">{view.lane === "side" && view.sideReplying && drafted ? "Replying…" : ""}</span>
              <button type="button" disabled={ending} onClick={() => void end(false)} className={`${ACTION} text-white/75`}>End side chat</button>
            </>
          ) : (
            // Ended in another window while this one was writing to it: nothing
            // moves by itself, so the words being typed can't land in Main.
            <>
              <span role="status">Side chat ended</span>
              <button type="button" onClick={() => { setTarget("main"); textareaRef.current?.focus(); }} className={`${ACTION} ml-auto text-white/75`}>Back to Main</button>
            </>
          )}
      </div>
    </>
  );
}
