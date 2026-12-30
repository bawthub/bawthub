export type SlashArg = {
  /** Machine name, e.g. "bot". */
  name: string;
  /** Hint shown in the menu, e.g. "<bot>". */
  placeholder: string;
  required: boolean;
};

/** API/DB record shape (icon is a name string). */
export interface SlashCommandRecord {
  id: string;
  trigger: string;
  title: string;
  description: string;
  template: string;
  promptShort?: string | null;
  color: string;
  icon: string;
  args?: SlashArg[] | null;
  /** App action this command runs instead of inserting `template`. */
  actionId?: string | null;
  sortOrder: number;
}

/** Added to installs already in use by the `limits-slash-command` data change. */
export const LIMITS_SLASH_RECORD: Omit<SlashCommandRecord, "id"> = {
  trigger: "limits", title: "Limits",
  description: "Show balances and subscription limits",
  template: "", actionId: "limits", color: "text-sky-300", icon: "Gauge", sortOrder: 4,
};

/** The commands a new install starts with; also what the client shows until they load. */
export const DEFAULT_SLASH_RECORDS: Array<Omit<SlashCommandRecord, "id">> = [
  {
    trigger: "tail", title: "Tail recent",
    description: "Pull your last messages back into context",
    template: "self tail", color: "text-cyan-300", icon: "History", sortOrder: 0,
  },
  {
    trigger: "recap", title: "Recap",
    description: "Summarize recent history into a cold-start briefing",
    template: "self recap", color: "text-amber-300", icon: "Sparkles", sortOrder: 1,
  },
  {
    trigger: "fwd", title: "Forward to bot",
    description: "Forward your last N messages to another bot",
    template: "self fwd ", color: "text-violet-300", icon: "Forward", sortOrder: 2,
    args: [
      { name: "bot", placeholder: "<bot>", required: true },
      { name: "N", placeholder: "<N>", required: true },
    ],
  },
  {
    trigger: "new", title: "New chat",
    description: "Start a fresh session. Choose how much history to keep: 90m, 1h, 7d, 2w or 30k tokens",
    template: "/new", color: "text-emerald-300", icon: "Plus", sortOrder: 3,
  },
  LIMITS_SLASH_RECORD,
];
