import {
  Forward,
  Gauge,
  History,
  Lock,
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
  AlarmClock,
  AudioLines,
  CalendarClock,
  Cpu,
  GitBranch,
  ListChecks,
  MessagesSquare,
  Minimize2,
  Phone,
  Volume2,
  type LucideIcon,
} from "lucide-react";
import { APP_ACTIONS, commandNeedsArg, findAppAction, isAppActionId, type AppActionId } from "./appActions";
import type { ActionArg, ActionChoice, AppActionDefinition } from "./appActionTypes";
import { builtInCommandId, type SavedSlashCommands, type SlashCommandRecord } from "./slashCommandRecords";

/**
 * Slash commands for the chat composer. The built-ins come from the action
 * list (`appActions.ts`); the ones someone saved come from the DB. Both end up
 * in one list here, `mergeSlashCommands`, used to suggest and to run.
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
  Gauge,
  Lock,
  AlarmClock,
  AudioLines,
  CalendarClock,
  Cpu,
  GitBranch,
  ListChecks,
  MessagesSquare,
  Minimize2,
  Phone,
  Volume2,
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

/** Render shape used by the composer/menu (icon resolved to a component). */
export interface SlashCommand {
  id: string;
  /** Text typed after the leading slash, e.g. "tail" → user types "/tail". */
  trigger: string;
  /** Other names that run it when typed in full. */
  aliases?: readonly string[];
  title: string;
  description: string;
  /** Icon name as stored (for the editor). */
  iconName: string;
  /** Resolved icon component (for rendering). */
  icon: LucideIcon;
  /** Tailwind text-color class for the icon, e.g. "text-cyan-300". */
  color: string;
  /** Ordered argument descriptors — present only for commands that take args. */
  args?: readonly ActionArg[];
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
}

/** Map an API record to the render shape (resolves the icon component). */
export function toSlashCommand(rec: SlashCommandRecord): SlashCommand {
  const actionId = isAppActionId(rec.actionId) ? rec.actionId : undefined;
  return {
    id: rec.id,
    trigger: rec.trigger,
    title: rec.title,
    description: rec.description ?? "",
    iconName: rec.icon,
    icon: iconFor(rec.icon),
    color: rec.color || "text-white/70",
    // An action's arguments are its own; a saved copy only renames it.
    args: (actionId ? findAppAction(actionId)?.command?.args : rec.args) ?? undefined,
    template: rec.template,
    promptShort: rec.promptShort ?? undefined,
    actionId,
  };
}

/** A built-in as a menu row, under the names still free; null when none are. */
function builtInCommand(action: AppActionDefinition, taken: ReadonlySet<string>): SlashCommand | null {
  const { command } = action;
  if (!command) return null;
  const [trigger, ...aliases] = [command.name, ...(command.aliases ?? [])].filter((name) => !taken.has(name.toLowerCase()));
  if (!trigger) return null;
  return {
    id: builtInCommandId(action.id),
    trigger,
    aliases,
    title: action.label,
    description: action.description,
    iconName: action.icon,
    icon: iconFor(action.icon),
    color: action.color,
    args: command.args,
    template: command.template ?? "",
    actionId: command.template === undefined ? (action.id as AppActionId) : undefined,
  };
}

/**
 * The one list of commands: the saved ones in their saved order, then every
 * built-in this install hasn't removed. A saved command takes its own name
 * from a built-in and nothing more: someone's own /m leaves /msg alone.
 */
export function mergeSlashCommands(
  { commands, removed }: SavedSlashCommands,
  actions: readonly AppActionDefinition[] = APP_ACTIONS,
): SlashCommand[] {
  const saved = commands.map(toSlashCommand);
  const taken = new Set(saved.map((cmd) => cmd.trigger.toLowerCase()));
  const builtIns = actions
    .filter((action) => !removed.includes(action.id))
    .map((action) => builtInCommand(action, taken))
    .filter((cmd): cmd is SlashCommand => cmd !== null);
  return [...saved, ...builtIns];
}

/** The built-ins alone: the list until the saved ones load, or if they can't. */
export const BUILT_IN_SLASH_COMMANDS: SlashCommand[] = mergeSlashCommands({ commands: [], removed: [] });

/**
 * What the name at the start of a draft means. A draft outlives the command
 * list: someone can rename or remove a command, or save their own under its
 * name, while "/msg scout hi" waits in the box. Bound, it still means that action.
 */
export interface DraftBinding {
  name: string;
  actionId: AppActionId;
}

/** True while `draft` still starts with the bound name. */
export function bindingHolds(draft: string, { name }: DraftBinding): boolean {
  const next = draft.charAt(name.length + 1);
  return draft.slice(0, name.length + 1).toLowerCase() === `/${name.toLowerCase()}` && (!next || /\s/.test(next));
}

/**
 * The message a command is being typed over, while the draft is still a slash
 * and some words. It follows edits made to it since `before`, the draft it was
 * last known in; if the edit reached outside it, all the words count as it.
 */
export function messageUnder(draft: string, under: string | null | undefined, before = draft): string | null {
  const words = under ? /^\/\S*\s+(?=\S)/.exec(draft) : null;
  if (!under || !words) return null;
  if (draft.endsWith(under) && /\s/.test(draft.charAt(draft.length - under.length - 1))) return under;
  const head = before.endsWith(under) ? before.slice(0, -under.length) : "";
  return draft.slice(/\s$/.test(head) && draft.startsWith(head) ? head.length : words[0].length) || null;
}

/** The list for one draft: the bound name runs its action, whoever has that name now. */
export function bindCommand(commands: SlashCommand[], binding: DraftBinding | null | undefined): SlashCommand[] {
  const action = findAppAction(binding?.actionId);
  if (!binding || !action) return commands;
  const name = binding.name.toLowerCase();
  const owner = commands.find((cmd) => nameMatches(cmd, name));
  if (owner && (owner.actionId === action.id || owner.id === builtInCommandId(action.id))) return commands;
  const row = builtInCommand(action, new Set());
  return row ? [{ ...row, trigger: binding.name, aliases: undefined }, ...commands.filter((cmd) => cmd !== owner && cmd.id !== row.id)] : commands;
}

/** Every name that runs `actionId`, e.g. msg and m for direct messages. */
export function commandNames(commands: readonly SlashCommand[], actionId: AppActionId): string[] {
  return commands.filter((cmd) => cmd.actionId === actionId).flatMap((cmd) => [cmd.trigger, ...(cmd.aliases ?? [])]);
}

export interface SlashParseResult {
  /** True when the draft is a slash-command line (starts with "/", single line). */
  active: boolean;
  /** The trigger fragment typed so far (after "/", before first space). */
  query: string;
  /** Everything after the first space — the raw argument text. */
  argsText: string;
  /** Lines below a command that takes a named argument: a message already being
   *  written, kept in the box while the command runs. */
  kept: string;
  /** Commands matching `query` (or the committed command once args are typed). */
  matches: SlashCommand[];
  /** Exact trigger match for `query`, if any. */
  exact: SlashCommand | null;
}

const EMPTY: SlashParseResult = {
  active: false,
  query: "",
  argsText: "",
  kept: "",
  matches: [],
  exact: null,
};

const nameMatches = (cmd: SlashCommand, lowerName: string) =>
  cmd.trigger.toLowerCase() === lowerName || !!cmd.aliases?.some((alias) => alias.toLowerCase() === lowerName);

/**
 * Parse a composer draft into slash-command state against `commands`.
 *
 * A draft is a slash line when it starts with "/". Once the user types a space
 * after the trigger they've committed to a command, so matches narrow to that
 * single exact command (showing its arg hints) rather than the prefix list.
 *
 * With a line break it is an ordinary message that happens to start with "/",
 * unless the first word is a command that can use it: an action that takes
 * words gets every line; any other action, and a prompt with a required
 * argument, reads its first line and leaves the rest (`kept`) in the box. So an
 * action's name never turns into a message by adding a line under it.
 *
 * `browsing` is for a "/" the slash button put before a message already there:
 * the words after it (line breaks too) are that message, not a commitment, so
 * matches stay the prefix list.
 *
 * `under` is that message (see `messageUnder`), and stays known once the name is
 * complete: it is always `kept`, and only words typed ahead of it are arguments.
 * If it was edited since, there is no telling the two apart, so all of it is kept.
 */
export function parseSlash(
  value: string,
  commands: readonly SlashCommand[] = BUILT_IN_SLASH_COMMANDS,
  browsing = false,
  under: string | null = null,
): SlashParseResult {
  if (!value.startsWith("/")) return EMPTY;

  const body = value.slice(1);
  const spaceIdx = body.search(/\s/);
  const committed = spaceIdx !== -1;
  const query = committed ? body.slice(0, spaceIdx) : body;
  let argsText = committed ? body.slice(spaceIdx + 1) : "";
  let kept = "";
  const lowerQ = query.toLowerCase();
  const exact = commands.find((c) => nameMatches(c, lowerQ)) ?? null;

  if (!browsing && !exact && value.includes("\n")) return EMPTY;
  if (under && argsText.trim()) {
    const at = argsText.length - under.length;
    const whole = argsText.endsWith(under) && (at === 0 || /\s/.test(argsText[at - 1]));
    kept = whole ? under : argsText;
    argsText = whole ? argsText.slice(0, at).trim() : "";
  } else if (exact && !browsing && value.includes("\n")) {
    const needsArg = commandNeedsArg({ name: exact.trigger, args: exact.args });
    const bareFirstLine = body[spaceIdx] === "\n";
    if (!exact.actionId && (!needsArg || bareFirstLine)) return EMPTY;
    if (needsArg || !exact.args?.length) {
      const lineEnd = bareFirstLine ? -1 : argsText.indexOf("\n");
      kept = argsText.slice(lineEnd + 1);
      argsText = argsText.slice(0, Math.max(lineEnd, 0));
    }
  }

  // Substring match on trigger OR title so a mid-word query ("tail" →
  // "self-tail", or the friendly title "Tail recent") still narrows the list.
  // Prefix-startsWith made a renamed/hyphenated trigger un-findable.
  //
  // Ranked by relevance so the BEST match is index 0 (the highlighted row):
  //   0 whole name · 1 trigger-prefix · 2 trigger-substring · 3 title-prefix · 4 title-only.
  // Without this, a title-only hit ("re" in "Tail recent") could outrank a
  // trigger hit ("re" in "self-recap") purely by list order.
  const rank = (c: SlashCommand): number => {
    const t = c.trigger.toLowerCase();
    const title = c.title.toLowerCase();
    if (nameMatches(c, lowerQ)) return 0;
    if (t.startsWith(lowerQ)) return 1;
    if (t.includes(lowerQ)) return 2;
    if (title.startsWith(lowerQ)) return 3;
    if (title.includes(lowerQ)) return 4;
    return 99;
  };
  const matches = committed && !browsing
    ? exact
      ? [exact]
      : []
    : commands
        .filter((c) => rank(c) < 99)
        .sort((a, b) => rank(a) - rank(b));

  return { active: true, query, argsText, kept, matches, exact };
}

/**
 * A row's second line: what an action does, or the text a prompt command
 * sends (its short override when present), so the user sees exactly what a
 * command will do.
 */
export function promptLabel(cmd: SlashCommand): string {
  if (cmd.actionId) return cmd.description || `Runs: ${findAppAction(cmd.actionId)?.label ?? cmd.actionId}`;
  return (cmd.promptShort ?? cmd.template).trim();
}

/** The argument the menu lists values for, e.g. the models of `/model`. */
export const choiceArg = (cmd: SlashCommand | null | undefined): ActionArg | undefined =>
  cmd?.actionId ? cmd.args?.find((arg) => arg.kind === "choice") : undefined;

/** Choices matching what is typed: ones that start with it first, else listed order. */
export function matchingChoices(choices: readonly ActionChoice[], typed: string): ActionChoice[] {
  const q = typed.trim().toLowerCase();
  const rank = ({ label, aliases = [] }: ActionChoice) => {
    const fields = [label, ...aliases].map((field) => field.toLowerCase());
    return fields.includes(q) ? 0 : fields.some((f) => f.startsWith(q)) ? 1 : fields.some((f) => f.includes(q)) ? 2 : 99;
  };
  return choices.filter((choice) => rank(choice) < 99).sort((a, b) => (q ? rank(a) - rank(b) : 0));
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
  /** `draft` is what stays in the bar: words the action has no use for. */
  | { kind: "action"; actionId: AppActionId; text: string; draft: string }
  /** `caret` is where typing goes on. */
  | { kind: "insert"; text: string; caret: number }
  | { kind: "send"; text: string; draft: string };

/** "/name " with the words already in the box under it, so none are lost while its argument is typed. */
export function commandDraft(name: string, draft: string): { text: string; caret: number } {
  const head = `/${name} `;
  return { text: draft ? `${head}\n${draft}` : head, caret: head.length };
}

/**
 * Resolve picking `cmd` against the current `draft`. `insert` (click / Tab)
 * completes a prompt into the bar; `run` (Enter / Send) sends it, unless a
 * required arg is still missing, in which case it inserts instead. A command
 * bound to an app action runs that action either way, with the words after
 * the trigger as its text (`/all fix your tree` → "fix your tree"); one that
 * must be told something first ("/model") is written into the bar.
 */
export function resolveSlashOutcome(cmd: SlashCommand, draft: string, mode: "insert" | "run", browsing = false, under: string | null = null): SlashOutcome {
  const parsed = parseSlash(draft, [cmd], browsing, under);
  // Picked from the list while a message was already there: that message is not its argument.
  const typed = parsed.exact === cmd || !browsing ? parsed : { ...parsed, argsText: "", kept: [parsed.argsText, parsed.kept].filter(Boolean).join(" ") };
  const words = typed.argsText.trim();
  if (cmd.actionId) {
    if (commandNeedsArg({ name: cmd.trigger, args: cmd.args })) return { kind: "insert", ...commandDraft(cmd.trigger, typed.kept) };
    const takesWords = !!cmd.args?.length;
    return takesWords
      ? { kind: "action", actionId: cmd.actionId, text: words, draft: typed.kept }
      : { kind: "action", actionId: cmd.actionId, text: "", draft: [typed.argsText, typed.kept].filter(Boolean).join("\n") };
  }
  const text = typed.argsText
    ? cmd.template.endsWith(" ") ? cmd.template + typed.argsText : `${cmd.template} ${typed.argsText}`
    : cmd.template;
  const filled = words ? words.split(/\s+/).length : 0;
  const required = cmd.args?.filter((a) => a.required).length ?? 0;
  if (mode === "insert" || filled < required) {
    return { kind: "insert", text: typed.kept ? `${text}\n${typed.kept}` : text, caret: text.length };
  }
  return { kind: "send", text, draft: typed.kept };
}
