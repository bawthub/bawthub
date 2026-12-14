/** Runtime keys the Tuning page offers to add (shared with Settings search, TASK-921). */
export interface CuratedKey {
  key: string;
  description: string;
  /** Prefilled on Configure; omit when there is no install-independent default. */
  defaultValue?: unknown;
  placeholder: string;
}

export const CURATED_KEYS: CuratedKey[] = [
  {
    key: "agent.dispatch_url_override",
    description:
      "Optional base URL for manual and automatic task dispatch links. Leave unset to keep the current AGENT_ORIGIN/request-origin behavior.",
    placeholder: '"https://bawthub.example.com"',
  },
];
