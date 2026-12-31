"use client";

import { useQuery } from "@tanstack/react-query";
import { usePreference } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { appBuildQuery, versusOffered } from "../nativeShell/appBuild";
import { useShellDictation } from "./useShellDictation";

/** Why it does nothing in this phone's app, or undefined where it works. */
function useUnsupportedNote(): string | undefined {
  const { canAutoSend, app } = useShellDictation();
  // The server offers only the Android app, so an iPhone has no update to point at.
  const build = useQuery({ ...appBuildQuery, enabled: !canAutoSend && app?.platform === "android" }).data;
  if (canAutoSend) return undefined;
  return app && build?.available && versusOffered(app, build) < 0
    ? "This phone's app is too old for it, and a newer version is out. Update the app first; until then you press Send yourself here."
    : "This phone's app doesn't support it yet, so you press Send yourself here.";
}

/**
 * The dictation auto-send switch (TASK-4823): its saved value and its words,
 * for the Voices page and the chat menu's Voice section (TASK-5032).
 */
export function useAutoSendSetting() {
  const [on, setOn] = usePreference(ACCOUNT_PREF_KEYS.dictationAutoSend, false);
  return {
    label: "Send after I stop speaking",
    hint: "Dictation only. You have 3 seconds to cancel or keep talking. Off by default.",
    warning: useUnsupportedNote(),
    on,
    setOn,
  };
}
