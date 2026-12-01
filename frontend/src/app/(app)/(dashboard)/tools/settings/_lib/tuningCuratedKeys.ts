/** Runtime keys the Tuning page offers to add (shared with Settings search, TASK-921). */
export interface CuratedKey {
  key: string;
  description: string;
  /** Prefilled on Configure; omit when there is no install-independent default. */
  defaultValue?: unknown;
  placeholder: string;
}

const CLAUDE_CODE_DISALLOWED_TOOLS = [
  "EnterPlanMode",
  "ExitPlanMode",
  "EnterWorktree",
  "ExitWorktree",
];

export const CURATED_KEYS: CuratedKey[] = [
  {
    key: "agent.dispatch_url_override",
    description:
      "Optional base URL for manual and automatic task dispatch links. Leave unset to keep the current AGENT_ORIGIN/request-origin behavior.",
    placeholder: '"https://bawthub.example.com"',
  },
  {
    key: "claude_code_disallowed_tools",
    description:
      "Global Claude Code harness policy. Tool names in this JSON array are withheld from every SDK turn; changes apply on the next command.",
    defaultValue: CLAUDE_CODE_DISALLOWED_TOOLS,
    placeholder: '["EnterPlanMode", "ExitPlanMode"]',
  },
  {
    key: "memory.importance_threshold",
    description:
      "Minimum importance score for storing a memory (0–1). Higher = stricter, fewer memories saved.",
    defaultValue: 0.5,
    placeholder: "0.5",
  },
  {
    key: "memory.retention_days",
    description: "How many days to retain memories before automatic decay/pruning.",
    defaultValue: 90,
    placeholder: "90",
  },
  {
    key: "memory.decay_rate",
    description:
      "Importance decay per day (0–1). Higher values cause memories to fade faster.",
    defaultValue: 0.05,
    placeholder: "0.05",
  },
  {
    key: "memory.consolidation_similarity_threshold",
    description:
      "Cosine similarity threshold (0–1) for grouping related memories during consolidation.",
    defaultValue: 0.85,
    placeholder: "0.85",
  },
  {
    key: "memory.embedding_model",
    description: "Embedding model alias used when generating memory vectors.",
    defaultValue: "text-embedding-3-small",
    placeholder: '"text-embedding-3-small"',
  },
];
