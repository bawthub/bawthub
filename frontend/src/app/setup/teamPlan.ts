/**
 * Setup's team planner (TASK-3065): the user says what BawtHub is for, and
 * Setup proposes a team from the preset catalog with a plain chain of who
 * answers to whom.
 *
 * Roles never come from bot names: `lead`, `coder`, `reviewer` and `arbiter`
 * are the presets' tags, a coordinator is one the server says coordinates, and
 * a preset without tags is an assistant. Pure: the panel renders what this returns.
 */

export type TeamPurpose = "solo" | "everyday" | "software";
export type TeamSize = "full" | "small";
export type TeamRole = "lead" | "coordinator" | "coder" | "reviewer" | "arbiter" | "assistant";

/** The preset fields the planner reads (a `BotPreset` subset). */
export interface TeamPreset {
  ref: string;
  name: string;
  tags?: string[];
  /** The server's word that its bot will be a coordinator (from capabilities, not the name). */
  coordinates?: boolean;
  recommended?: boolean;
}

export interface TeamMember {
  ref: string;
  role: TeamRole;
  /** Part of the proposed team (checked by default). */
  proposed: boolean;
}

/** The teams on offer, for the coordinator a new install starts with. */
export function purposes(coordinator: { name: string; icon?: string } | null): { id: TeamPurpose; icon: string; title: string; detail: string }[] {
  return [
    { id: "solo", icon: coordinator?.icon || "🤖", title: `Just ${coordinator?.name ?? "a coordinator"}`, detail: "Not sure? Start here. One bot that answers questions, follows the news, writes and does longer jobs" },
    { id: "everyday", icon: "🏠", title: "Everyday help", detail: `Adds a second bot for quick questions while ${coordinator?.name ?? "the coordinator"} works on longer jobs` },
    { id: "software", icon: "💻", title: "Building software", detail: "Adds a team that plans, codes, reviews and merges" },
  ];
}

/** Plain words for each role: a short label and its job in one line. */
export const ROLE_COPY: Record<TeamRole, { label: string; plural: string; job: string }> = {
  lead: {
    label: "Lead", plural: "Leads",
    job: "Sets direction and holds the quality bar: approves plans and settles hard calls. Comes to you only with real problems, or when you ask.",
  },
  coordinator: {
    label: "Coordinator", plural: "Coordinators",
    job: "Your main contact. Turns what you ask into tasks, hands them out and keeps them moving.",
  },
  coder: { label: "Coder", plural: "Coders", job: "Builds what the coordinator assigns." },
  reviewer: { label: "Reviewer", plural: "Reviewers", job: "Checks each change before it's merged." },
  arbiter: { label: "Merger", plural: "Mergers", job: "Merges approved changes and settles conflicts between them." },
  assistant: { label: "Assistant", plural: "Assistants", job: "Your everyday helper: quick questions, writing and ideas." },
};

/** Follows "<bot> can". True of every bot setup creates, whatever its role, connection
 *  or model: a new install starts with computer access off (TASK-4073). */
export const NEW_BOT_ABILITIES = "search the web, and work with files and run commands in a workspace of their own. They can use your computer only if you allow it.";

/** What the plan does with a bot; no action when it isn't in the plan, so whether it exists isn't known. */
interface PlannedBot { name: string; action?: string }

/**
 * An assistant's job, saying it is no less able than the coordinator beside
 * it (TASK-4906). Setup only knows the abilities of bots it creates: one that
 * already exists gets the job alone, and only two new ones are compared.
 */
export function assistantJob(assistant: PlannedBot, coordinator: PlannedBot | null): string {
  const { job } = ROLE_COPY.assistant;
  if (assistant.action === "skip") return job;
  const roles = coordinator ? ` ${assistant.name} handles quick requests; ${coordinator.name} hands out tasks.` : "";
  if (assistant.action === "create" && coordinator?.action === "create") {
    return `${job}${roles} Both can ${NEW_BOT_ABILITIES}`;
  }
  return `${job}${roles} ${assistant.action === "create" ? assistant.name : "A new assistant"} can ${NEW_BOT_ABILITIES}`;
}

/** Layer order: who sits above whom. */
const ORDER: TeamRole[] = ["lead", "coordinator", "coder", "reviewer", "arbiter", "assistant"];

/** How many of each role a purpose proposes; roles listed with 0 are offered unchecked. */
const SHAPES: Record<TeamPurpose, Record<TeamSize, Partial<Record<TeamRole, number>>>> = {
  solo: { full: { coordinator: 1 }, small: { coordinator: 1 } },
  software: {
    full: { lead: 1, coordinator: 1, coder: 3, reviewer: 1, arbiter: 1 },
    small: { lead: 0, coordinator: 1, coder: 1, reviewer: 1, arbiter: 0 },
  },
  everyday: {
    full: { assistant: 1, coordinator: 1 },
    small: { assistant: 1, coordinator: 1 },
  },
};

/** A preset's role from its tags, highest layer first; null when it has no team role. */
export function roleOf(preset: Pick<TeamPreset, "tags" | "coordinates">): TeamRole | null {
  const tags = preset.tags ?? [];
  if (!tags.length) return "assistant";
  for (const role of ORDER) {
    if (role === "coordinator" ? preset.coordinates : role !== "assistant" && tags.includes(role)) return role;
  }
  return null;
}

/** Recommended first, otherwise catalog order; the server picks its coordinator the same way. */
function ranked<T extends TeamPreset>(presets: readonly T[]): T[] {
  return [...presets].sort((a, b) => Number(!!b.recommended) - Number(!!a.recommended));
}

/** A selection for a new install always has a coordinator (TASK-4069). */
export function withCoordinator(selection: string[], presets: readonly TeamPreset[], required: boolean): string[] {
  const offered = ranked(presets.filter((preset) => preset.coordinates));
  if (!required || !offered.length || offered.some((preset) => selection.includes(preset.ref))) return selection;
  return [...selection, offered[0].ref];
}

/** The coordinator the user will talk to: the checked one, else the one setup would add. */
export function startingCoordinator<T extends TeamPreset>(selection: readonly string[], presets: readonly T[]): T | null {
  const offered = ranked(presets.filter((preset) => preset.coordinates));
  return offered.find((preset) => selection.includes(preset.ref)) ?? offered[0] ?? null;
}

/** The one checked coordinator a new install can't drop, or null when it may be unchecked. */
export function lockedCoordinator(selection: readonly string[], presets: readonly TeamPreset[], required: boolean): string | null {
  const checked = presets.filter((preset) => preset.coordinates && selection.includes(preset.ref));
  return required && checked.length === 1 ? checked[0].ref : null;
}

/** Shown on the locked row, where another coordinator is on offer and where none is. */
export const ONLY_COORDINATOR_NOTE = "Always included.";
export const LOCKED_COORDINATOR_NOTE = "Always included: this is the bot you start with. To swap it, check another coordinator first.";

/**
 * The team for a purpose: every preset whose role the purpose uses, in layer
 * order, the first N of each role proposed. Recommended presets rank first
 * within a role; otherwise the catalog order holds.
 */
export function proposeTeam(presets: readonly TeamPreset[], purpose: TeamPurpose, size: TeamSize = "full"): TeamMember[] {
  const shape = SHAPES[purpose][size];
  const members: TeamMember[] = [];
  for (const role of ORDER) {
    const want = shape[role];
    if (want === undefined) continue;
    ranked(presets.filter((preset) => roleOf(preset) === role)).forEach((preset, i) => members.push({ ref: preset.ref, role, proposed: i < want }));
  }
  return members;
}

/** Who the user talks to: the first checked coordinator, else the lead, else an assistant, else anyone. */
export function mainContact(members: readonly TeamMember[], checked: ReadonlySet<string>): TeamMember | null {
  const on = members.filter((m) => checked.has(m.ref));
  for (const role of ["coordinator", "lead", "assistant"] as TeamRole[]) {
    const found = on.find((m) => m.role === role);
    if (found) return found;
  }
  return on[0] ?? null;
}

/**
 * Who a checked member answers to: the lead and the contact answer to you;
 * a coordinator under a lead answers to the lead; everyone else answers to
 * the contact. Null means "you".
 */
export function reportsTo(member: TeamMember, members: readonly TeamMember[], checked: ReadonlySet<string>): string | null {
  const contact = mainContact(members, checked);
  const lead = members.find((m) => m.role === "lead" && checked.has(m.ref));
  if (member.role === "lead") return null;
  if (member.role === "coordinator") return lead ? lead.ref : null;
  if (!contact || contact.ref === member.ref) return null;
  return contact.ref;
}

/**
 * Starting model choices: a reviewer works best on a different provider from
 * the bots whose changes it checks, so when the usable models span providers,
 * checked reviewers start on the first model from a provider other than the
 * default (first usable) one. Everyone else keeps the automatic pick.
 */
export function suggestedEndpoints(
  members: readonly TeamMember[],
  checked: ReadonlySet<string>,
  usable: readonly { id: number; vendor: string }[],
): Record<string, number> {
  const base = usable[0]?.vendor;
  const other = usable.find((endpoint) => endpoint.vendor !== base);
  if (!other) return {};
  const out: Record<string, number> = {};
  for (const m of members) if (m.role === "reviewer" && checked.has(m.ref)) out[m.ref] = other.id;
  return out;
}

function list(names: string[], join = "and"): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} ${join} ${names[names.length - 1]}`;
}

/**
 * One plain line on how work flows through the checked team, for example
 * "You tell <coordinator> what you want. <coordinator> hands work to
 * <coders>. <reviewer> reviews each change and <merger> merges approved
 * changes." Beside an assistant the user has two bots to talk to, so it says
 * what to bring to which. Names come from the user's presets.
 */
export function teamFlow(members: readonly TeamMember[], checked: ReadonlySet<string>, nameOf: (ref: string) => string): string {
  const on = members.filter((m) => checked.has(m.ref));
  const contact = mainContact(members, checked);
  if (!contact) return "Pick at least one bot.";
  const names = (role: TeamRole) => on.filter((m) => m.role === role && m.ref !== contact.ref).map((m) => nameOf(m.ref));
  const who = nameOf(contact.ref);
  const steps: string[] = [];
  const coders = names("coder");
  const reviewers = names("reviewer");
  const mergers = names("arbiter");
  if (coders.length) steps.push(`${who} hands work to ${list(coders)}`);
  if (reviewers.length) steps.push(`${list(reviewers)} ${reviewers.length > 1 ? "review" : "reviews"} each change`);
  if (mergers.length) steps.push(`${list(mergers)} ${mergers.length > 1 ? "merge" : "merges"} approved changes`);
  const assistants = contact.role === "coordinator" ? names("assistant") : [];
  let text = assistants.length ? `Give ${who} the jobs that take a while, like “compare laptops for school and pick one”.` : `You tell ${who} what you want.`;
  // Handing out work is its own sentence: "hands work to Al and Codex
  // reviews each change" would read as work going to both.
  const [first, ...rest] = steps;
  if (first) text += ` ${first}.`;
  if (rest.length) text += ` ${list(rest)}.`;
  const lead = on.find((m) => m.role === "lead" && m.ref !== contact.ref);
  if (lead) text += ` ${nameOf(lead.ref)} sets direction and checks quality.`;
  if (assistants.length) text += ` Ask ${list(assistants, "or")} quick questions, like “what goes with salmon?”. If you’re not sure, start with ${who}.`;
  return text;
}
