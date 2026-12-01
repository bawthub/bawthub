import type { PromptSnippet } from "./types";

export const PROMPT_SNIPPETS: PromptSnippet[] = [
  {
    id: "persona",
    label: "Persona Block",
    body: "\n## Persona\n- Voice:\n- Traits:\n- Boundaries:\n",
  },
  {
    id: "response_style",
    label: "Response Style",
    body: "\n## Response Style\n- Keep answers concise and direct.\n- Prefer concrete recommendations over generic advice.\n",
  },
  {
    id: "tools_policy",
    label: "Tools Policy",
    body: "\n## Tool Use Policy\n- Call tools when precision matters.\n- Do not fabricate tool outputs.\n- If a tool fails, state failure and offer fallback.\n",
  },
  {
    id: "memory_policy",
    label: "Memory Policy",
    body: "\n## Memory Policy\n- Store stable long-term preferences.\n- Avoid storing transient emotional states.\n- Ask for confirmation before storing sensitive facts.\n",
  },
];
