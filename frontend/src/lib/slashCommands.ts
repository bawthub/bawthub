import {
  Forward,
  History,
  Plus,
  Sparkles,
  Zap,
  Star,
  Wand2,
  MessageSquare,
  VolumeX,
  Bot,
  Send,
  Bookmark,
  Terminal,
  Users,
  type LucideIcon,
} from "lucide-react";
import { findAppAction, isAppActionId, type AppActionId } from "./appActions";

/**
 * Slash commands for the chat composer — runtime-editable (add-on-demand).
 *
 * A slash command is a keyboard shortcut for a little "mini-prompt": the user
 * types `/`, the grown-bar menu shows matches, and the command's `template` is
 * inserted (Tab / click) or expanded-and-sent (Enter). Commands are stored in
 * the DB (`SlashCommand` table) and fetched via `useSlashCommands`; the
 * `DEFAULT_SLASH_COMMANDS` below are an offline fallback and the server seed.
 *
 * The DB stores `icon` as a name string; the client resolves it to a Lucide
 * component through the ICONS registry (`iconFor`). Add a new selectable icon
 * by adding it to ICONS.
 */

/** Selectable icons, keyed by the name stored in the DB. */
export const ICONS: Record<string, LucideIcon> = {
  Sparkles,
  History,
  Forward,
  Plus,
  Zap,
  Star,
  Wand2,
  MessageSquare,
  VolumeX,
  Bot,
  Send,
  Bookmark,
  Terminal,
  Users,
};

/** Ordered icon names for the editor's icon picker. */
export const ICON_NAMES = Object.keys(ICONS);

/** Resolve an icon name to its component, falling back to Sparkles. */
export function iconFor(name: string): LucideIcon {
  return ICONS[name] ?? Sparkles;
}

/** Selectable icon-color classes for the editor's color picker. */
export const COLOR_CHOICES = [
  "text-cyan-300",
  "text-amber-300",
  "text-violet-300",
  "text-emerald-300",
  "text-rose-300",
  "text-sky-300",
  "text-lime-300",
  "text-fuchsia-300",
  "text-orange-300",
  "text-white/70",
];

export interface SlashArg {
  /** Machine name, e.g. "bot". */
  name: string;
  /** Hint shown in the menu, e.g. "<bot>". */
  placeholder: string;
  required: boolean;
}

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

/** Render shape used by the composer/menu (icon resolved to a component). */
export interface SlashCommand {
  id: string;
  /** Text typed after the leading slash, e.g. "tail" → user types "/tail". */
  trigger: string;
  title: string;
  description: string;
  /** Icon name as stored (for the editor). */
  iconName: string;
  /** Resolved icon component (for rendering). */
  icon: LucideIcon;
  /** Tailwind text-color class for the icon, e.g. "text-cyan-300". */
  color: string;
  /** Ordered argument descriptors — present only for commands that take args. */
  args?: SlashArg[];
  /**
   * The literal text inserted into the composer when the command is picked.
   * Commands that take args end with a trailing space so the cursor lands
   * ready for the user to type them (e.g. "self fwd " → user adds "vex 10").
   */
  template: string;
  /** Optional short label shown in the menu when `template` is long. */
  promptShort?: string;
  /**
   * Set when the command runs an app action (TASK-1694) instead of inserting
   * `template`; the words after the trigger become the action's text. Unknown
   * stored ids resolve to undefined so the command degrades to a prompt.
   */
  actionId?: AppActionId;
  sortOrder: number;
}

/** Map an API record to the render shape (resolves the icon component). */
export function toSlashCommand(rec: SlashCommandRecord): SlashCommand {
  return {
    id: rec.id,
    trigger: rec.trigger,
    title: rec.title,
    description: rec.description ?? "",
    iconName: rec.icon,
    icon: iconFor(rec.icon),
    color: rec.color || "text-white/70",
    args: rec.args ?? undefined,
    template: rec.template,
    promptShort: rec.promptShort ?? undefined,
    actionId: isAppActionId(rec.actionId) ? rec.actionId : undefined,
    sortOrder: rec.sortOrder ?? 0,
  };
}

/**
 * Offline fallback + server seed. Kept in sync with DEFAULT_COMMANDS in
 * server/routes/slash-commands.ts. Ids are placeholders (the real rows carry
 * DB cuids); editing in fallback mode won't persist.
 */
const DEFAULT_RECORDS: SlashCommandRecord[] = [
  {
    id: "default-tail", trigger: "tail", title: "Tail recent",
    description: "Pull your last messages back into context",
    template: "self tail", color: "text-cyan-300", icon: "History", sortOrder: 0,
  },
  {
    id: "default-recap", trigger: "recap", title: "Recap",
    description: "Summarize recent history into a cold-start briefing",
    template: "self recap", color: "text-amber-300", icon: "Sparkles", sortOrder: 1,
  },
  {
    id: "default-fwd", trigger: "fwd", title: "Forward to bot",
    description: "Forward your last N messages to another bot",
    template: "self fwd ", color: "text-violet-300", icon: "Forward", sortOrder: 2,
    args: [
      { name: "bot", placeholder: "<bot>", required: true },
      { name: "N", placeholder: "<N>", required: true },
    ],
  },
  {
    id: "default-new", trigger: "new", title: "New chat",
    description: "Start a fresh session. Choose how much history to keep: 90m, 1h, 7d, 2w or 30k tokens",
    template: "/new", color: "text-emerald-300", icon: "Plus", sortOrder: 3,
  },
];

export const DEFAULT_SLASH_COMMANDS: SlashCommand[] =
  DEFAULT_RECORDS.map(toSlashCommand);

export interface SlashParseResult {
  /** True when the draft is a slash-command line (starts with "/", single line). */
  active: boolean;
  /** The trigger fragment typed so far (after "/", before first space). */
  query: string;
  /** Everything after the first space — the raw argument text. */
  argsText: string;
  /** Commands matching `query` (or the committed command once args are typed). */
  matches: SlashCommand[];
  /** Exact trigger match for `query`, if any. */
  exact: SlashCommand | null;
}

const EMPTY: SlashParseResult = {
  active: false,
  query: "",
  argsText: "",
  matches: [],
  exact: null,
};

/**
 * Parse a composer draft into slash-command state against `commands`.
 *
 * A draft is a slash line only when it starts with "/" and contains no newline
 * (so multi-line messages that happen to start with "/" never trigger the menu).
 * Once the user types a space after the trigger they've committed to a command,
 * so matches narrow to that single exact command (showing its arg hints) rather
 * than the prefix list.
 */
export function parseSlash(
  value: string,
  commands: SlashCommand[] = DEFAULT_SLASH_COMMANDS,
): SlashParseResult {
  if (!value.startsWith("/") || value.includes("\n")) return EMPTY;

  const body = value.slice(1);
  const spaceIdx = body.search(/\s/);
  const committed = spaceIdx !== -1;
  const query = committed ? body.slice(0, spaceIdx) : body;
  const argsText = committed ? body.slice(spaceIdx + 1) : "";
  const lowerQ = query.toLowerCase();

  const exact =
    commands.find((c) => c.trigger.toLowerCase() === lowerQ) ?? null;

  // Substring match on trigger OR title so a mid-word query ("tail" →
  // "self-tail", or the friendly title "Tail recent") still narrows the list.
  // Prefix-startsWith made a renamed/hyphenated trigger un-findable.
  //
  // Ranked by relevance so the BEST match is index 0 (the highlighted row):
  //   0 trigger-prefix · 1 trigger-substring · 2 title-prefix · 3 title-only.
  // Without this, a title-only hit ("re" in "Tail recent") could outrank a
  // trigger hit ("re" in "self-recap") purely by DB sortOrder.
  const rank = (c: SlashCommand): number => {
    const t = c.trigger.toLowerCase();
    const title = c.title.toLowerCase();
    if (t.startsWith(lowerQ)) return 0;
    if (t.includes(lowerQ)) return 1;
    if (title.startsWith(lowerQ)) return 2;
    if (title.includes(lowerQ)) return 3;
    return 99;
  };
  const matches = committed
    ? exact
      ? [exact]
      : []
    : commands
        .filter((c) => rank(c) < 99)
        .sort((a, b) => rank(a) - rank(b) || a.sortOrder - b.sortOrder);

  return { active: true, query, argsText, matches, exact };
}

/**
 * The prompt text to show in the menu row: the short override when present,
 * otherwise the raw template (trimmed of the trailing arg-space). This is the
 * actual text that gets inserted/sent, so the user sees exactly what a command
 * does rather than a hand-written description.
 */
export function promptLabel(cmd: SlashCommand): string {
  if (cmd.actionId) return `Runs: ${findAppAction(cmd.actionId)?.label ?? cmd.actionId}`;
  return (cmd.promptShort ?? cmd.template).trim();
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

/**
 * Split a trigger into highlighted / plain segments for the typed `query`,
 * so the matched characters can be emphasized in the menu.
 */
export function highlightTrigger(trigger: string, query: string): HighlightSegment[] {
  if (!query) return [{ text: trigger, match: false }];

  const idx = trigger.toLowerCase().indexOf(query.toLowerCase());
  if (idx === -1) return [{ text: trigger, match: false }];

  const segs: HighlightSegment[] = [];
  if (idx > 0) segs.push({ text: trigger.slice(0, idx), match: false });
  segs.push({ text: trigger.slice(idx, idx + query.length), match: true });
  if (idx + query.length < trigger.length) {
    segs.push({ text: trigger.slice(idx + query.length), match: false });
  }
  return segs;
}

/**
 * Placeholders for the arguments not yet typed, e.g. after "/fwd vex" this
 * returns "<N>". Used to render an inline hint next to the command.
 */
export function remainingArgHint(cmd: SlashCommand, argsText: string): string {
  if (!cmd.args?.length) return "";
  const filled = argsText.trim() ? argsText.trim().split(/\s+/).length : 0;
  return cmd.args
    .slice(filled)
    .map((a) => a.placeholder)
    .join(" ");
}

/** What picking a slash command does to the composer draft. */
export type SlashOutcome =
  | { kind: "action"; actionId: AppActionId; text: string }
  | { kind: "insert"; text: string }
  | { kind: "send"; text: string };

/**
 * Resolve picking `cmd` against the current `draft`. `insert` (click / Tab)
 * completes the template into the bar; `run` (Enter / Send) sends it, unless a
 * required arg is still missing, in which case it inserts instead. A command
 * bound to an app action runs that action either way, with the words after
 * the trigger as its text (`/all fix your tree` → "fix your tree").
 */
export function resolveSlashOutcome(cmd: SlashCommand, draft: string, mode: "insert" | "run"): SlashOutcome {
  const { argsText } = parseSlash(draft);
  if (cmd.actionId) return { kind: "action", actionId: cmd.actionId, text: argsText.trim() };
  const text = argsText
    ? cmd.template.endsWith(" ") ? cmd.template + argsText : `${cmd.template} ${argsText}`
    : cmd.template;
  if (mode === "insert") return { kind: "insert", text };
  const filled = argsText.trim() ? argsText.trim().split(/\s+/).length : 0;
  const required = cmd.args?.filter((a) => a.required).length ?? 0;
  return filled < required ? { kind: "insert", text } : { kind: "send", text };
}
