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
];
