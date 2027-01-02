import { AvatarThumb } from "@/app/avatar/AvatarThumb";
import { RadioGroup } from "@/lib/ui/RadioGroup";
import type { BotPreset, BotPresetRow, BotPresetsState, PresetEndpoints } from "./api";
import { PresetIdentityEditor, presetRowNote } from "./BotPresetsPanel";
import { COMPANION_LOOKS } from "./companion";
import { cleanEndpoints, type PresetIdentity, type TeamModelOption } from "./presetLineup";
import {
  LOCKED_COORDINATOR_NOTE,
  ONLY_COORDINATOR_NOTE,
  ROLE_COPY,
  assistantJob,
  lockedCoordinator,
  mainContact,
  proposeTeam,
  purposes,
  reportsTo,
  teamFlow,
  type TeamMember,
  type TeamPurpose,
  type TeamSize,
} from "./teamPlan";

/** "Something else" is the flat preset list; "companion" is someone to talk to, with no lineup. */
export type SetupPurpose = TeamPurpose | "other" | "companion";

export const TEAM_PURPOSE_STORAGE_KEY = "bawthub-setup-team-purpose";
export const TEAM_SIZE_STORAGE_KEY = "bawthub-setup-team-size";

export function readPurpose(storage: Pick<Storage, "getItem">): SetupPurpose | null {
  const value = storage.getItem(TEAM_PURPOSE_STORAGE_KEY);
  return value === "solo" || value === "software" || value === "everyday" || value === "other" || value === "companion" ? value : null;
}

export function readTeamSize(storage: Pick<Storage, "getItem">): TeamSize {
  return storage.getItem(TEAM_SIZE_STORAGE_KEY) === "small" ? "small" : "full";
}

/** Unsent per-preset model choices, kept across reloads before setup is finished. */
export const TEAM_ENDPOINTS_STORAGE_KEY = "bawthub-setup-preset-endpoints";

export function readTeamEndpoints(storage: Pick<Storage, "getItem">): PresetEndpoints {
  try {
    const raw = JSON.parse(storage.getItem(TEAM_ENDPOINTS_STORAGE_KEY) ?? "null") as unknown;
    return raw && typeof raw === "object" ? cleanEndpoints(raw, Object.keys(raw)) ?? {} : {};
  } catch {
    return {};
  }
}

/** Every offered preset, by ref. */
export function presetsByRef(state: BotPresetsState): Map<string, BotPreset> {
  return new Map(state.packs.flatMap((pack) => pack.presets.map((preset) => [preset.ref, preset] as const)));
}

/** Who to start with; the answer shapes the proposed team. */
export function PurposePicker({ value, onChange, coordinator, companion = false, disabled }: {
  value: SetupPurpose | null; onChange: (purpose: SetupPurpose) => void;
  coordinator: { name: string; icon?: string } | null; disabled?: boolean;
  /** Offers someone to talk to, which only a new install can start with. */
  companion?: boolean;
}) {
  const options = [
    ...(companion ? [{ id: "companion" as const, icon: <AvatarThumb path={COMPANION_LOOKS[0].path} className="h-10 w-10 rounded-full" />,
      title: "Someone to talk to", detail: "A companion who remembers you" }] : []),
    ...purposes(coordinator), { id: "other" as const, icon: "🧩", title: "Something else", detail: "Pick bots yourself from the full list" },
  ];
  return (
    <section className="space-y-3">
      <h3 className="text-title font-semibold text-white/85">Who do you want to start with?</h3>
      <RadioGroup cards label="Who do you want to start with?" value={value} onChange={onChange} disabled={disabled}
        options={options.map((option) => ({ value: option.id, label: option.title, icon: option.icon, description: option.detail }))} />
    </section>
  );
}

interface TeamPanelProps {
  state: BotPresetsState;
  purpose: TeamPurpose;
  size: TeamSize;
  onSize: (size: TeamSize) => void;
  selection: string[];
  onToggle: (ref: string) => void;
  identities: Record<string, PresetIdentity>;
  onIdentityChange: (ref: string, fields: PresetIdentity) => void;
  models: TeamModelOption[];
  /** The model picked in step 1, which every bot gets unless another is chosen. */
  stepOneModel?: number | null;
  endpoints: PresetEndpoints;
  onEndpoint: (ref: string, id: number | null) => void;
  /** Opens the Add model dialog for a bot nothing in the library can run yet. */
  onAddModel?: () => void;
  disabled?: boolean;
}

/** The coordinator's job when no other bot is there to hand work to. */
const SOLO_JOB = "Turns what you ask into tasks and gets them done.";

/** Why a list can hold a Claude or GPT model when only OpenRouter is connected (TASK-4380). */
const OPENROUTER_NOTE = "Your OpenRouter key gives you access to models from several companies.";

/**
 * The option that leaves the model to setup. It names the model (TASK-3524) and
 * where it came from, so it reads differently from the same model further down
 * the list (TASK-4380). `picked`: the user chose another model, so the plan
 * no longer says what this option would give.
 */
export function automaticLabel(row: BotPresetRow | undefined, models: readonly TeamModelOption[],
  stepOneModel: number | null = null, picked = false): string {
  const id = picked ? stepOneModel : row?.endpoint_id;
  const model = models.find((m) => m.id === id);
  if (model) return `${model.id === stepOneModel ? "From step 1" : "Picked for you"}: ${model.label}`;
  // An existing bot is skipped and keeps its model, so only a real gap asks for one.
  return !picked && row?.code === "no_chat_model" ? "Choose a model" : "Automatic";
}

/**
 * The proposed team as a chain of command: each bot's job, who it answers to
 * and its model, with the rest of the matching presets offered below.
 */
export function TeamPanel(props: TeamPanelProps) {
  const { state, purpose, size, onSize, selection, disabled } = props;
  const byRef = presetsByRef(props.state);
  const members = proposeTeam([...byRef.values()], purpose, size);
  const checked = new Set(selection);
  const nameOf = (ref: string) => props.identities[ref]?.name?.trim() || byRef.get(ref)?.name || ref;
  const contact = mainContact(members, checked);
  const proposed = members.filter((m) => m.proposed);
  // One coordinator is enough; another shows only where it's already chosen.
  const more = members.filter((m) => !m.proposed && (m.role !== "coordinator" || checked.has(m.ref)));
  const rows = new Map(state.plan.map((row) => [row.ref, row]));
  const locked = lockedCoordinator(selection, [...byRef.values()], state.coordinator_required);

  const coordinators = [...proposed, ...more].filter((m) => m.role === "coordinator").length;
  const solo = purpose === "solo";
  // Said once, under the first model list on screen.
  const openRouterNoteOn = props.models.length > 1 && props.models.some((model) => model.vendor === "openrouter")
    ? [...proposed, ...more].find((m) => checked.has(m.ref))?.ref : undefined;

  const planned = (ref: string) => ({ name: nameOf(ref), action: rows.get(ref)?.action });

  const memberRow = (m: TeamMember) => {
    const preset = byRef.get(m.ref);
    if (!preset) return null;
    const on = checked.has(m.ref);
    const id = `team-${m.ref.replace(/[^a-z0-9_-]/gi, "-")}`;
    const custom = props.identities[m.ref];
    const boss = on ? reportsTo(m, members, checked) : null;
    const job = solo && m.role === "coordinator" ? SOLO_JOB
      : m.role === "assistant" ? assistantJob(planned(m.ref), contact?.role === "coordinator" ? planned(contact.ref) : null)
      : ROLE_COPY[m.role].job;
    const needsModel = on && rows.get(m.ref)?.code === "no_chat_model" && !!props.onAddModel;
    const note = on && !needsModel ? presetRowNote(rows.get(m.ref)) : null;
    const isContact = on && contact?.ref === m.ref;
    return (
      <li key={m.ref} className={`rounded-lg border ${on ? "border-cyan-300/40 bg-cyan-300/[0.06]" : "border-white/10 bg-white/[0.025]"}`}>
        <label htmlFor={id} className="flex min-h-11 cursor-pointer items-start gap-3 p-4 text-body">
          <input id={id} type="checkbox" checked={on} disabled={disabled || locked === m.ref} onChange={() => props.onToggle(m.ref)}
            className="mt-1 size-4 shrink-0 accent-cyan-300 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-cyan-300" />
          <span className="min-w-0 space-y-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              {(custom?.avatar || preset.icon) && <span aria-hidden="true">{custom?.avatar || preset.icon}</span>}
              <span className="font-medium text-white/90">{nameOf(m.ref)}</span>
              {!solo && <span className="rounded-full border border-white/15 px-2 py-0.5 text-caption text-white/60">{ROLE_COPY[m.role].label}</span>}
              {isContact && <span className="rounded-full border border-emerald-300/30 px-2 py-0.5 text-caption text-emerald-100/80">You talk to this bot</span>}
            </span>
            <span className="block leading-6 text-white/65">{isContact && m.role !== "coordinator" ? `Your main contact. ${job}` : job}</span>
            {on && <span className="block leading-6 text-white/50">Answers to {boss ? nameOf(boss) : "you"}</span>}
            {!solo && locked === m.ref && <span className="block leading-6 text-white/50">{coordinators > 1 ? LOCKED_COORDINATOR_NOTE : ONLY_COORDINATOR_NOTE}</span>}
            {note && <span className="block leading-6 text-amber-100/80">{note}</span>}
          </span>
        </label>
        {needsModel && (
          <div className="px-4 pb-3 pl-11">
            <button type="button" disabled={disabled} onClick={props.onAddModel}
              className="min-h-11 text-left text-body text-amber-100/90 underline underline-offset-4 hover:text-amber-50 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50">
              Add a chat model
            </button>
          </div>
        )}
        {on && props.models.length === 1 && (
          <p className="border-t border-white/10 px-4 py-3 text-caption text-white/60">Model: {props.models[0].label}</p>
        )}
        {on && props.models.length > 1 && (
          <label className="flex flex-col gap-1 border-t border-white/10 px-4 py-3 text-caption text-white/60 sm:flex-row sm:items-center sm:gap-3">
            <span className="shrink-0">{m.role === "lead" ? "Model (give the lead your strongest)" : m.role === "reviewer" ? "Model (another provider catches more)" : "Model"}</span>
            <select value={props.endpoints[m.ref] ?? ""} disabled={disabled}
              onChange={(event) => props.onEndpoint(m.ref, event.target.value ? Number(event.target.value) : null)}
              className="min-h-11 w-full min-w-0 rounded-lg border border-white/15 bg-slate-950/70 px-3 text-body text-white focus-visible:outline-2 focus-visible:outline-cyan-300 sm:flex-1">
              <option value="">{automaticLabel(rows.get(m.ref), props.models, props.stepOneModel, !!props.endpoints[m.ref])}</option>
              {props.models.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
            </select>
          </label>
        )}
        {m.ref === openRouterNoteOn && <p className="px-4 pb-3 text-caption text-white/60">{OPENROUTER_NOTE}</p>}
        {on && <PresetIdentityEditor preset={preset} value={custom} disabled={disabled}
          onChange={(fields) => props.onIdentityChange(m.ref, fields)} />}
      </li>
    );
  };

  return (
    <section className="space-y-4" aria-label={solo ? "Your first bot" : "Your team"}>
      {!solo && <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="space-y-1">
          <h3 className="text-title font-semibold text-white/85">Your team</h3>
          <p className="max-w-2xl text-reading leading-7 text-white/60">Each bot has one job. Rename any of them, or uncheck one you don't want.</p>
        </div>
        {purpose === "software" && (
          <div className="flex gap-2" role="group" aria-label="Team size">
            {(["full", "small"] as const).map((option) => (
              <button key={option} type="button" aria-pressed={size === option} disabled={disabled} onClick={() => onSize(option)}
                className={`min-h-11 rounded-lg border px-4 text-body focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-50 ${size === option ? "border-cyan-300/40 bg-cyan-300/10 text-white" : "border-white/20 text-white/75"}`}>
                {option === "full" ? "Full team" : "Small team"}
              </button>
            ))}
          </div>
        )}
      </div>
      <p className="rounded-lg border border-white/10 bg-white/[0.025] px-4 py-3 text-body leading-6 text-white/75" aria-live="polite">
        {teamFlow(members, checked, nameOf)}
      </p>
      </>}
      {proposed.length === 0 && (
        <p className="text-body text-white/60">No preset fits this team yet. Choose “Something else” to pick bots yourself.</p>
      )}
      <ol className="space-y-3">{proposed.map(memberRow)}</ol>
      {more.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-body font-medium text-white/70">More you can add</h4>
          <ul className="space-y-3">{more.map(memberRow)}</ul>
        </div>
      )}
    </section>
  );
}
