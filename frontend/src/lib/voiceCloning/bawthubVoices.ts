/**
 * TASK-3564: the voices BawtHub ships (TASK-3563), offered in Setup as the
 * install's default voice. Each exists once per speech engine: a Moshi mix
 * (graphics card) and a Pocket voice (processor), under different catalog ids.
 */

export type VoiceEngine = "moshi" | "pocket";

export interface BawthubVoice {
  id: string;
  label: string;
  engine: VoiceEngine;
}

export const BAWTHUB_VOICES: readonly BawthubVoice[] = [
  { id: "bawthub-female", label: "BawtHub Female", engine: "moshi" },
  { id: "bawthub-male", label: "BawtHub Male", engine: "moshi" },
  { id: "pocket:bawthub-female", label: "BawtHub Female", engine: "pocket" },
  { id: "pocket:bawthub-male", label: "BawtHub Male", engine: "pocket" },
];

/** Pocket voices that ship with BawtHub or the engine: no recording of the owner's behind them. */
export function isBuiltInPocketVoice(id: string): boolean {
  const own = id.replace(/^pocket:/, "");
  return own === "alba" || BAWTHUB_VOICES.some((voice) => voice.id === `pocket:${own}`);
}

export interface CatalogVoice {
  id: string;
  name?: string | null;
  provider?: string;
}

/** One row of the voice backend's `/v1/tts/providers`. */
export interface EngineStatus {
  name: string;
  configured: boolean;
  healthy: boolean;
  extras?: { power?: unknown };
}

/** "asleep": Moshi freed the graphics card and wakes on the next use. */
export type EngineState = "ready" | "asleep" | "starting";

export interface VoiceGroup {
  engine: VoiceEngine;
  state: EngineState;
  voices: BawthubVoice[];
}

/** The engine's state, or null when this install doesn't have it. */
function engineState(engine: VoiceEngine, providers: readonly EngineStatus[] | null): EngineState | null {
  // Status unreadable: the catalog only lists engines that answer.
  if (!providers) return "ready";
  const status = providers.find((provider) => provider.name === engine);
  if (!status?.configured) return null;
  if (!status.healthy) return "starting";
  const power = status.extras?.power;
  return typeof power === "string" && power !== "awake" ? "asleep" : "ready";
}

/**
 * The shipped voices to offer, by engine. A starting engine lists its voices
 * even though the catalog hides them until it answers. `pocketSettling`:
 * Pocket is restarting or registering its clones, so missing voices are on
 * their way rather than absent.
 */
export function bawthubVoiceGroups(
  catalog: readonly CatalogVoice[],
  providers: readonly EngineStatus[] | null,
  pocketSettling = false,
): VoiceGroup[] {
  const ids = new Set(catalog.map((voice) => voice.id));
  const groups: VoiceGroup[] = [];
  for (const engine of ["moshi", "pocket"] as const) {
    const shipped = BAWTHUB_VOICES.filter((voice) => voice.engine === engine);
    const listed = shipped.filter((voice) => ids.has(voice.id));
    let state = engineState(engine, providers);
    if (engine === "pocket" && pocketSettling && listed.length < shipped.length) state = "starting";
    if (!state) continue;
    const voices = state === "starting" ? shipped : listed;
    if (voices.length) groups.push({ engine, state, voices });
  }
  return groups;
}

/** Name and engine of any voice id: the catalog's, else the shipped voice's. */
export function describeVoice(id: string, catalog: readonly CatalogVoice[]): { name: string; engine: string | null } {
  const listed = catalog.find((voice) => voice.id === id);
  const shipped = BAWTHUB_VOICES.find((voice) => voice.id === id);
  return { name: listed?.name || shipped?.label || id, engine: listed?.provider ?? shipped?.engine ?? null };
}

/** The global `default_voice` runtime setting, "" when unset or not a string. */
export function currentDefaultVoice(settings: { settings: { key: string; value: unknown }[] } | undefined): string {
  const value = settings?.settings.find((setting) => setting.key === "default_voice")?.value;
  return typeof value === "string" ? value : "";
}
