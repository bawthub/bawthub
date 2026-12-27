"use client";

// The agent bots working on projects, with their live status (moved out of
// the Projects page header into the Tasks section bar, TASK-2010).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useBots } from "@/lib/useBots";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useNavigateToBot } from "@/app/useNavigateToBot";
import { asBotSlug } from "@/lib/botSlug";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { getPalette } from "@/lib/botColorUtils";
import { useStreamingBotIds } from "@/app/chat/stream/useStreamingBotIds";
import { useRunningTurnsKnown } from "@/lib/runningTurnsKnown";
import type { ProjectTask, ProjectWithTasks } from "./projectsView";

type BotTaskInfo = { active: number; total: number; streaming: boolean; activeTasks: ProjectTask[] };

export default function BotStatusStrip({ projects }: { projects: ProjectWithTasks[] }) {
  const { bots } = useBots();
  const colorMap = useBotColors();
  const streamingBotIds = useStreamingBotIds();
  const navigateToBot = useNavigateToBot();

  const agentBots = useMemo(() => {
    const botIds = new Set<string>();
    for (const p of projects) {
      if (p.agentBotId) botIds.add(p.agentBotId);
      for (const t of p.tasks) {
        if (t.agentBotId) botIds.add(t.agentBotId);
      }
    }
    return bots.filter((b) => botIds.has(b.slug));
  }, [bots, projects]);

  // Derive per-bot status + collect active task objects
  const botStatuses = useMemo(() => {
    const map = new Map<string, BotTaskInfo>();
    for (const bot of agentBots) {
      map.set(bot.slug, { active: 0, total: 0, streaming: false, activeTasks: [] });
    }
    for (const p of projects) {
      for (const t of p.tasks) {
        const bid = t.agentBotId ?? p.agentBotId;
        if (!bid) continue;
        const entry = map.get(bid);
        if (!entry) continue;
        entry.total++;
        if (t.status === "IN_PROGRESS" || t.status === "PLANNING") {
          entry.active++;
          entry.activeTasks.push(t);
        }
      }
    }
    for (const botId of streamingBotIds) {
      const entry = map.get(botId);
      if (entry) entry.streaming = true;
    }
    return map;
  }, [agentBots, projects, streamingBotIds]);

  if (agentBots.length === 0) return null;

  return (
    <div className="flex shrink-0 items-center gap-2">
      {agentBots.map((bot) => {
        const palette = getPalette(colorMap, bot.color);
        const status = botStatuses.get(bot.slug);

        return (
          <BotAvatarWithPopover
            key={bot.slug}
            bot={bot}
            palette={palette}
            status={status}
            onChat={() => {
              const validated = asBotSlug(bot.slug, bots);
              if (validated) navigateToBot(validated, { surface: "chat" });
            }}
          />
        );
      })}
    </div>
  );
}

/* ─── Bot avatar with hover tooltip (portalled) ─────────── */
function BotAvatarWithPopover({
  bot,
  palette,
  status,
  onChat,
}: {
  bot: ReturnType<typeof useBots>["bots"][number];
  palette: ReturnType<typeof getPalette>;
  status: BotTaskInfo | undefined;
  onChat: () => void;
}) {
  const [showTooltip, setShowTooltip] = useState(false);
  const [tooltipPos, setTooltipPos] = useState<{ x: number; y: number } | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const avatarRef = useRef<HTMLButtonElement>(null);

  const isActive = (status?.active ?? 0) > 0;
  const isStreaming = status?.streaming ?? false;
  const runningTurnsKnown = useRunningTurnsKnown((s) => s.known);
  // Memoise to keep referential stability across renders (downstream useMemo
  // hooks dep on this array).
  const activeTasks = useMemo(() => status?.activeTasks ?? [], [status?.activeTasks]);

  const updatePosition = useCallback(() => {
    const el = avatarRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    setTooltipPos({
      x: rect.left + rect.width / 2,
      y: rect.top,
    });
  }, []);

  const handleMouseEnter = useCallback(() => {
    if (leaveTimer.current) { clearTimeout(leaveTimer.current); leaveTimer.current = null; }
    hoverTimer.current = setTimeout(() => {
      updatePosition();
      setShowTooltip(true);
    }, 250);
  }, [updatePosition]);

  const handleMouseLeave = useCallback(() => {
    if (hoverTimer.current) { clearTimeout(hoverTimer.current); hoverTimer.current = null; }
    leaveTimer.current = setTimeout(() => setShowTooltip(false), 150);
  }, []);

  useEffect(() => {
    return () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
      if (leaveTimer.current) clearTimeout(leaveTimer.current);
    };
  }, []);

  // Build tooltip text: bot name + active tasks on separate lines
  const tooltipLines = useMemo(() => {
    const lines: string[] = [bot.name];
    if (isStreaming) lines.push("Streaming…");
    if (activeTasks.length > 0) {
      for (const t of activeTasks) {
        lines.push(`${t.shortId}: ${t.title}`);
      }
    } else if (!isStreaming) {
      lines.push(runningTurnsKnown ? "Idle" : "Checking…");
    }
    return lines;
  }, [bot.name, isStreaming, runningTurnsKnown, activeTasks]);

  return (
    <div
      className="relative shrink-0"
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
    >
      <button
        ref={avatarRef}
        type="button"
        onClick={(e) => { e.stopPropagation(); onChat(); }}
        className="relative cursor-pointer transition-transform hover:scale-105 active:scale-95"
      >
        <BotAvatar avatar={bot.avatar} palette={palette} size="xl" />
        <span
          className={`absolute bottom-0 right-0 block h-3 w-3 rounded-full border-2 border-slate-900 ${
            isStreaming
              ? "bg-blue-400 animate-pulse"
              : isActive
                ? "bg-emerald-400"
                : "bg-white/20"
          }`}
        />
        {isActive && (
          <span className="absolute -top-1 -right-1 flex h-4 min-w-[1rem] items-center justify-center rounded-full bg-blue-500 px-1 text-caption font-bold text-white leading-none shadow-sm">
            {status!.active}
          </span>
        )}
      </button>

      {/* Tooltip — portalled to body so it escapes overflow:hidden */}
      {showTooltip && tooltipPos && typeof document !== "undefined" && createPortal(
        <div
          className="fixed z-popup max-w-xs rounded-lg border border-white/15 bg-slate-950/95 px-3 py-2 shadow-xl backdrop-blur pointer-events-none animate-fade-in"
          style={{
            left: tooltipPos.x,
            top: tooltipPos.y,
            transform: "translate(-50%, calc(-100% - 8px))",
          }}
        >
          {tooltipLines.map((line, i) => (
            <p
              key={i}
              className={
                i === 0
                  ? "text-caption font-semibold text-white/90 whitespace-nowrap"
                  : "text-caption text-white/55 whitespace-nowrap truncate max-w-[240px]"
              }
            >
              {line}
            </p>
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}

