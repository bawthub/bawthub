import { useEffect, useState } from "react";
import { getFirstBotDefaults } from "./api";
import { type FirstBotDraft } from "./FirstBotPanel";
import { DRAFT_STORAGE_KEY, readStoredDraft } from "./wizardStorage";

/** The custom bot being filled in, kept across reloads. */
export function useFirstBotDraft(pastConnect: boolean) {
  const [draft, setDraft] = useState<FirstBotDraft>(readStoredDraft);

  useEffect(() => {
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  }, [draft]);

  // Load the editable prompt; never overwrite what was typed.
  useEffect(() => {
    if (!pastConnect) return;
    let active = true;
    void getFirstBotDefaults().then(
      (defaults) => {
        if (!active) return;
        setDraft((current) => ({ ...current, systemPrompt: current.systemPrompt || defaults.default_system_prompt }));
      },
      () => undefined, // the prompt field stays editable and required
    );
    return () => { active = false; };
  }, [pastConnect]);

  return { draft, setDraft };
}
