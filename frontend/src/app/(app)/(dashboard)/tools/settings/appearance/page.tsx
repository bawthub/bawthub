"use client";

import SectionHeader from "../_components/SectionHeader";
import ImpactNotice from "../_components/ImpactNotice";
import DesktopColumns from "../../_components/DesktopColumns";
import AppearancePanel, { APPEARANCE_ROW } from "./_components/AppearancePanel";
import BotColorSettings from "./_components/BotColorSettings";
import ToolChipColorSettings from "./_components/ToolChipColorSettings";
import CallSoundSettings from "./_components/CallSoundSettings";
import { HOME_WIDGETS, useHomeWidgets } from "@/lib/homeWidgets";
import { usePreference } from "@/lib/preferences";
import { MINIMUM_TEXT_SIZE_OPTIONS, useMinimumTextSize, type MinimumTextSize } from "@/lib/minimumTextSize";
import { DEFAULT_SHOW_CHAT_MODEL, SHOW_CHAT_MODEL_KEY } from "@/app/chat/modelLabel";
import { DEFAULT_SHOW_CHAT_TIMELINE, SHOW_CHAT_TIMELINE_KEY } from "@/app/chat/timeline/timelinePreference";
import { DEFAULT_SHOW_OPS_STRIP, SHOW_OPS_STRIP_KEY } from "@/app/system/opsStripVisibility";

const CHECK_ROW = `${APPEARANCE_ROW} flex min-h-11 cursor-pointer items-center gap-3 px-3 py-2 transition hover:bg-sky-400/[0.055] focus-within:ring-2 focus-within:ring-[var(--focus-ring)]`;

export default function AppearanceSettingsPage() {
  const [minimumTextSize, setMinimumTextSize] = useMinimumTextSize();
  const [showModel, setShowModel] = usePreference(SHOW_CHAT_MODEL_KEY, DEFAULT_SHOW_CHAT_MODEL);
  const [showTimeline, setShowTimeline] = usePreference(SHOW_CHAT_TIMELINE_KEY, DEFAULT_SHOW_CHAT_TIMELINE);
  const [showOpsStrip, setShowOpsStrip] = usePreference(SHOW_OPS_STRIP_KEY, DEFAULT_SHOW_OPS_STRIP);
  const homeWidgets = useHomeWidgets();

  return (
    <>
      <SectionHeader
        title="Appearance"
        description="Chat display, Home sections, call sounds, bot colors and tool chip colors."
      />

      <div className="@container space-y-5">
        <DesktopColumns className="gap-5">
        <AppearancePanel title="Readable text">
          <label className="flex flex-col gap-2 text-body font-medium text-[var(--text-primary)]" htmlFor="minimum-text-size">
            Minimum text size
            <select
              id="minimum-text-size"
              value={minimumTextSize}
              onChange={(event) => setMinimumTextSize(Number(event.target.value) as MinimumTextSize)}
              aria-describedby="minimum-text-size-help"
              className="min-h-11 w-full rounded-xl border border-[var(--border-default)] bg-slate-900 px-3 py-2 text-reading text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] sm:max-w-xs"
            >
              {MINIMUM_TEXT_SIZE_OPTIONS.map((size) => <option key={size} value={size}>{size}px{size === 12 ? " (default)" : ""}</option>)}
            </select>
          </label>
          <p id="minimum-text-size-help" className="mt-2 text-caption text-[var(--text-secondary)]">
            Applies immediately and saves with your preferences. Smaller labels and chat text grow to this minimum; larger text stays unchanged. Diff-reader zoom and decorative avatar glyphs keep their own sizing.
          </p>
        </AppearancePanel>

        <AppearancePanel title="Chat display">
          <label className={CHECK_ROW}>
            <input
              type="checkbox"
              checked={showModel}
              onChange={(event) => setShowModel(event.target.checked)}
              className="h-5 w-5 shrink-0 accent-cyan-400"
            />
            <span className="min-w-0">
              <span className="block text-body font-medium text-[var(--text-primary)]">Show model and provider in turn stats</span>
              <span className="block text-caption text-[var(--text-secondary)]">Show the model slug and serving provider in each reply's stats panel.</span>
            </span>
          </label>
          <label className={`${CHECK_ROW} mt-3`}>
            <input
              type="checkbox"
              checked={showTimeline}
              onChange={(event) => setShowTimeline(event.target.checked)}
              className="h-5 w-5 shrink-0 accent-cyan-400"
            />
            <span className="min-w-0">
              <span className="block text-body font-medium text-[var(--text-primary)]">Show chat timeline</span>
              <span className="block text-caption text-[var(--text-secondary)]">Show the navigation rail on the left side of chat.</span>
            </span>
          </label>
          <label className={`${CHECK_ROW} mt-3`}>
            <input
              type="checkbox"
              checked={showOpsStrip !== false}
              onChange={(event) => setShowOpsStrip(event.target.checked)}
              className="h-5 w-5 shrink-0 accent-cyan-400"
            />
            <span className="min-w-0">
              <span className="block text-body font-medium text-[var(--text-primary)]">Show running ops jobs</span>
              <span className="block text-caption text-[var(--text-secondary)]">Show the strip of running releases, restarts and tests under the top bar. A system freeze or server restart notice still shows when this is off.</span>
            </span>
          </label>
        </AppearancePanel>

        <AppearancePanel title="Home">
          {HOME_WIDGETS.map((widget, index) => (
            <label key={widget.id} className={index > 0 ? `${CHECK_ROW} mt-3` : CHECK_ROW}>
              <input
                type="checkbox"
                checked={homeWidgets.isOn(widget.id)}
                onChange={(event) => homeWidgets.setOn(widget.id, event.target.checked)}
                className="h-5 w-5 shrink-0 accent-cyan-400"
              />
              <span className="min-w-0">
                <span className="block text-body font-medium text-[var(--text-primary)]">{widget.label}</span>
                <span className="block text-caption text-[var(--text-secondary)]">{widget.description}</span>
              </span>
            </label>
          ))}
        </AppearancePanel>

        <AppearancePanel title="Call sounds">
          <CallSoundSettings />
        </AppearancePanel>
        </DesktopColumns>

        <AppearancePanel
          title="Bot colors"
          description="Each bot's color in the app (exact #rrggbb or r, g, b) and an optional color name for the command line. Without a CLI color, the CLI uses a readable version of the UI color."
          aside={<ImpactNotice tone="info">Applies immediately and saves to the bot's profile.</ImpactNotice>}
        >
          <BotColorSettings />
        </AppearancePanel>

        <AppearancePanel
          title="Tool chip colors"
          description="The color of each tool type's chip on chat tool cards. Enter an exact #rrggbb or r, g, b; the chip fill and border follow it."
          aside={<ImpactNotice tone="info">Applies immediately and saves for everyone.</ImpactNotice>}
        >
          <ToolChipColorSettings />
        </AppearancePanel>
      </div>
    </>
  );
}
