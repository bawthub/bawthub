"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter } from "@/lib/routing";
import { appActionAvailableOn } from "@/lib/appActions";
import { useBots } from "@/lib/useBots";
import { useNavigationQuery } from "@/lib/navigation/client";
import {
  SHORTCUT_SEQUENCE_TIMEOUT_MS,
  detectShortcutPlatform,
  isReservedShortcut,
  isShortcutHelpTrigger,
  isShortcutTypingTarget,
  resolveNavigationShortcut,
  shortcutDisplayLabel,
  shortcutHasCommandModifier,
  shortcutRuntimeChord,
  shortcutStrokeFromEvent,
} from "@/lib/navigation/shortcuts";
import type { ResolvedNavigationShortcut } from "@/lib/navigation/shortcuts";
import ShortcutHelpDialog from "./ShortcutHelpDialog";
import { runAppAction } from "./appActions/appActionStore";
import { focusComposerShortcut } from "./chat/focusComposerShortcut";

export default function NavigationShortcutDispatcher() {
  const router = useRouter();
  const pathname = usePathname();
  const navigation = useNavigationQuery();
  const { bots, isLoading: botsLoading } = useBots();
  const platform = useMemo(() => detectShortcutPlatform(), []);
  const shortcuts = useMemo(() => navigation.data.shortcuts
    .filter((shortcut) => shortcut.enabled)
    .map((shortcut) => resolveNavigationShortcut(shortcut, navigation.data))
    .filter((shortcut): shortcut is ResolvedNavigationShortcut => shortcut !== null)
    .map((shortcut) => ({ ...shortcut, runtimeChord: shortcutRuntimeChord(shortcut.chord, platform) }))
    .filter((shortcut) => shortcut.runtimeChord !== "")
    .filter((shortcut) => shortcut.target.kind !== "ACTION" || appActionAvailableOn(shortcut.target.actionId, pathname)),
  [navigation.data, pathname, platform]);
  const pendingRef = useRef<string[]>([]);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);

  useEffect(() => {
    const clearPending = () => {
      pendingRef.current = [];
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      setHint(null);
    };

    const schedulePendingClear = () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(clearPending, SHORTCUT_SEQUENCE_TIMEOUT_MS);
    };

    const runShortcut = (shortcut: ResolvedNavigationShortcut) => {
      const target = shortcut.target;
      if (target.kind === "ACTION") {
        runAppAction(target.actionId);
        return;
      }
      if (target.kind === "DESTINATION" && ["chat.bot", "voice.bot"].includes(target.destinationKey)) {
        const botSlug = target.params?.bot;
        if (botsLoading) {
          setHint("Bots are still loading — try again");
          setTimeout(() => setHint(null), 1_800);
          return;
        }
        if (!botSlug || !bots.some((bot) => bot.slug === botSlug)) {
          setHint(`Bot “${botSlug || "unknown"}” is unavailable`);
          setTimeout(() => setHint(null), 2_400);
          return;
        }
      }
      if (shortcut.external) window.open(shortcut.href, "_blank", "noopener,noreferrer");
      else router.push(shortcut.href);
    };

    const match = (strokes: string[]) => {
      const chord = strokes.join(" ");
      const exact = shortcuts.find((shortcut) => shortcut.runtimeChord === chord);
      const hasPrefix = shortcuts.some((shortcut) => shortcut.runtimeChord.startsWith(`${chord} `));
      return { exact, hasPrefix };
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || helpOpen) return;
      if (event.target instanceof Element && event.target.closest("[data-shortcut-recorder]")) return;
      const stroke = shortcutStrokeFromEvent(event, platform);
      if (!stroke) return;
      if (isShortcutHelpTrigger(stroke, isShortcutTypingTarget(event.target))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        clearPending();
        setHelpOpen(true);
        return;
      }
      if (isReservedShortcut(stroke)) return;
      if (isShortcutTypingTarget(event.target) && !shortcutHasCommandModifier(stroke)) return;

      let candidate = [...pendingRef.current, stroke];
      let result = match(candidate);
      if (!result.exact && !result.hasPrefix && pendingRef.current.length > 0) {
        pendingRef.current = [];
        candidate = [stroke];
        result = match(candidate);
      }
      if (!result.exact && !result.hasPrefix) return;

      event.preventDefault();
      event.stopImmediatePropagation();
      if (result.exact) {
        clearPending();
        runShortcut(result.exact);
        return;
      }

      pendingRef.current = candidate;
      setHint(`${shortcutDisplayLabel(candidate.join(" "), platform)} …`);
      schedulePendingClear();
    };

    const onComposerKeyDown = (event: KeyboardEvent) => {
      if (!helpOpen) focusComposerShortcut(event);
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keydown", onComposerKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keydown", onComposerKeyDown);
      clearPending();
    };
  }, [bots, botsLoading, helpOpen, platform, router, shortcuts]);

  return (
    <>
      {hint ? <div aria-live="polite" className="pointer-events-none fixed bottom-5 left-1/2 z-notice-front -translate-x-1/2 rounded-xl border border-cyan-200/20 bg-slate-950/90 px-4 py-2 text-body font-semibold text-cyan-100 shadow-2xl backdrop-blur-xl">
        {hint}
      </div> : null}
      {helpOpen ? <ShortcutHelpDialog onClose={() => setHelpOpen(false)} /> : null}
    </>
  );
}
