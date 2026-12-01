"use client";

import { Navigation, NavigationOff } from "lucide-react";
import { useSplitView } from "./useSplitView";

/** Pinned-pane switch for whether this bot may move the app page (TASK-2626). */
export default function AutopilotToggle({ botId, botName }: { botId: string; botName: string }) {
  const on = useSplitView((state) => !state.autopilotOff.includes(botId));
  const setAutopilot = useSplitView((state) => state.setAutopilot);
  const label = on
    ? `Autopilot on: ${botName} can open pages beside this chat. Turn off`
    : `Autopilot off: ${botName} only offers links. Turn on`;

  return (
    <button
      type="button"
      onClick={() => setAutopilot(botId, !on)}
      aria-pressed={on}
      aria-label={label}
      title={label}
      data-autopilot={on ? "on" : "off"}
      data-pane-corner-control=""
      className={`absolute right-16 top-3 z-[70] flex h-11 w-11 items-center justify-center rounded-full border bg-slate-950/45 shadow-lg shadow-black/25 backdrop-blur-md transition-[background-color,border-color,color,transform] duration-200 ease-out hover:scale-105 active:scale-95 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/80 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950 motion-reduce:transition-none ${
        on
          ? "border-cyan-300/35 text-cyan-200 hover:bg-cyan-500/15"
          : "border-white/15 text-slate-400 hover:bg-white/10 hover:text-slate-200"
      }`}
    >
      {on ? <Navigation className="h-5 w-5" /> : <NavigationOff className="h-5 w-5" />}
    </button>
  );
}
