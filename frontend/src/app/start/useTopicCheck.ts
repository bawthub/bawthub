import { useEffect, useState } from "react";
import { checkTopic, pickedTopic, topicChoice, topicFindings, type TopicCheck } from "@/lib/topicReports";

/** Long enough that a pause in typing isn't taken for the end of it. */
const SETTLE_MS = 800;

export interface TopicState {
  /** The line under the box. */
  says: string;
  /** The line is about a problem: a refused topic or a failed search. */
  warns: boolean;
  /** Why this topic can't be used at all. An empty or failed search never sets it. */
  refused: string | null;
}

/** What a typed topic finds today, once the typing stops. */
export function useTopicCheck(text: string): TopicState {
  const choice = topicChoice(text);
  const picked = pickedTopic(text);
  const [outcome, setOutcome] = useState<{ choice: string; found: TopicCheck } | null>(null);
  useEffect(() => {
    if (!choice || pickedTopic(choice)) return;
    const stop = new AbortController();
    const timer = setTimeout(() => {
      void checkTopic(choice, stop.signal).then((found) => { if (!stop.signal.aborted) setOutcome({ choice, found }); });
    }, SETTLE_MS);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [choice]);
  if (!choice) return { says: "Type a topic or pick one below.", warns: false, refused: null };
  if (picked) return { says: `${picked.about}.`, warns: false, refused: null };
  if (outcome?.choice !== choice) return { says: "Looking for today’s stories…", warns: false, refused: null };
  const { found } = outcome;
  return {
    says: topicFindings(found), warns: "refused" in found || (!found.ready_made && !found.answered),
    refused: "refused" in found ? found.refused : null,
  };
}
