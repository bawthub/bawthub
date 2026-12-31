/**
 * The voices the chat Add voice sheet offers (TASK-1797), as one list across
 * providers, and how an added voice is found again in the picker catalog.
 * Pure: the sheet owns fetching and saving.
 */

import type { AuditionSource } from "./audition";
import type { AzureCatalogVoice } from "./azureCatalog";
import { MOSHI_LIBRARIES, pocketVoiceId, type VoiceEntry } from "./moshiVoiceLibrary";
import type { VoiceGender } from "./voiceSpeakers";
import type { LibraryVoices } from "./useVoiceLibrary";

export type AddProvider = "moshi" | "pocket" | "azure" | "grok";
export type GrokCatalogVoice = { id: string; name: string | null; description?: string | null };

/** The picker endpoint curates by default; Add must see the full available catalog. */
export async function fetchGrokCatalog(backendServerUrl: string, fetchFn: typeof fetch = fetch): Promise<GrokCatalogVoice[]> {
  const response = await fetchFn(`${backendServerUrl}/v1/tts/voices?provider=grok&only_available=true&all=true&refresh=true`, { cache: "no-store" });
  if (!response.ok) throw new Error(`Grok voice catalog unavailable (${response.status})`);
  const data = (await response.json()) as { voices?: GrokCatalogVoice[] };
  if (!Array.isArray(data.voices)) throw new Error("Invalid Grok voice catalog");
  return data.voices;
}

export type AddableVoice = {
  key: string;
  provider: AddProvider;
  label: string;
  /** Library and section, or Azure locale and gender. */
  detail: string;
  audition: AuditionSource;
  added: boolean;
  /** Saved, but switched off in voice pickers (TASK-4958). Never also `added`. */
  hidden?: boolean;
  /** Browse facets (TASK-2993): speaker gender and accent when known, and
   *  the library section (emotion/style) for grouped libraries. */
  gender?: VoiceGender;
  accent?: string;
  style?: string;
} & ({ provider: "moshi" | "pocket"; entry: VoiceEntry } | { provider: "azure"; azure: AzureCatalogVoice } | { provider: "grok"; grok: GrokCatalogVoice }
  /** TASK-3711: a saved voice no catalog lists right now (source off, offline
   *  library, local clone); shown so Added counts every saved voice. */
  | { provider: AddProvider; saved: { id: string; path?: string } });

/**
 * Saved voices with no catalog row of their own. A row stands for one saved
 * voice, so a second one on the same recording gets its own row; pass the ones
 * a catalog row should stand for first.
 */
export function savedOnlyRows(
  rows: readonly AddableVoice[],
  saved: readonly { provider: AddProvider; id: string; name: string; path?: string; enabled?: boolean }[],
): AddableVoice[] {
  const have = new Set(rows.filter((r) => r.added || r.hidden).map((r) => "saved" in r ? `${r.provider}:${r.saved.id}`
    : r.provider === "moshi" ? `moshi:path:${r.entry.path}`
      : r.provider === "azure" ? `azure:${r.azure.id}`
        : r.provider === "grok" ? `grok:${r.grok.id}` : `pocket:pocket:${pocketVoiceId(r.entry)}`));
  return saved
    .filter((v) => !have.delete(v.provider === "moshi" && v.path ? `moshi:path:${v.path}` : `${v.provider}:${v.id}`))
    .map((v) => ({
      key: `saved:${v.provider}:${v.id}`, provider: v.provider, label: v.name || v.id,
      detail: "", saved: { id: v.id, path: v.path },
      audition: { kind: "listed", voice: v.id }, ...(v.enabled === false ? { added: false, hidden: true } : { added: true }),
    }));
}

export type ExistingVoices = { moshiPaths: Set<string>; azureIds: Set<string>; grokIds: Set<string>; pocketIds: Set<string> };

const libraryLabel = (entry: VoiceEntry) =>
  entry.category === "local" ? "Local" : MOSHI_LIBRARIES.find((l) => l.key === entry.category)?.label ?? entry.category;
const genderWord = (gender: VoiceGender | undefined) => (gender === "female" ? "Female" : gender === "male" ? "Male" : "");
const entryDetail = (entry: VoiceEntry) =>
  [libraryLabel(entry), entry.label.includes(entry.group) ? "" : entry.group, genderWord(entry.gender), entry.accent]
    .filter(Boolean).join(" · ");
/** Facets of a library row; style only where the library groups by it. */
const entryFacets = (entry: VoiceEntry) => ({
  gender: entry.gender,
  accent: entry.accent,
  style: MOSHI_LIBRARIES.find((l) => l.key === entry.category)?.grouped ? entry.group : undefined,
});
const azureGender = (raw: string | undefined): VoiceGender | undefined =>
  /^female$/i.test(raw ?? "") ? "female" : /^male$/i.test(raw ?? "") ? "male" : undefined;

/** A reference recording only Pocket can speak: cloned on add. */
export function pocketCloneRow(entry: VoiceEntry, pocketIds: ReadonlySet<string>): AddableVoice {
  return {
    key: `pocket:${entry.referenceUrl ?? entry.path}`, provider: "pocket", label: entry.label, detail: entryDetail(entry), entry, ...entryFacets(entry),
    audition: { kind: "pocket", entry },
    added: pocketIds.has(`pocket:${pocketVoiceId(entry)}`),
  };
}

export function buildAddableVoices(
  libraries: LibraryVoices,
  azureVoices: readonly AzureCatalogVoice[] | null,
  { pocketOn, existing, grokVoices = [] }: { pocketOn: boolean; existing: ExistingVoices; grokVoices?: readonly GrokCatalogVoice[] },
): AddableVoice[] {
  const rows: AddableVoice[] = [];
  for (const lib of MOSHI_LIBRARIES) {
    for (const entry of libraries[lib.key]) {
      if (entry.moshiReady) {
        rows.push({
          key: `moshi:${entry.path}`, provider: "moshi", label: entry.label, detail: entryDetail(entry), entry, ...entryFacets(entry),
          audition: { kind: "engine", provider: "moshi", voice: entry.path },
          added: existing.moshiPaths.has(entry.path),
        });
      }
      // TASK-3017: Pocket can clone every recording, embedded or not. Rows are
      // shown per provider chip, so a Moshi-less install still lists them all.
      if (pocketOn) rows.push(pocketCloneRow(entry, existing.pocketIds));
    }
  }
  for (const azure of azureVoices ?? []) {
    rows.push({
      key: `azure:${azure.id}`, provider: "azure", label: azure.name || azure.id, azure,
      detail: [azure.extras.locale, azure.extras.gender].filter(Boolean).join(" · "),
      gender: azureGender(azure.extras.gender), accent: azure.extras.locale || undefined,
      audition: { kind: "engine", provider: "azure", voice: azure.id },
      added: existing.azureIds.has(azure.id),
    });
  }
  for (const grok of grokVoices) {
    rows.push({
      key: `grok:${grok.id}`, provider: "grok", label: grok.name || grok.id, grok,
      detail: grok.description || "xAI · cloud synthesis",
      audition: { kind: "engine", provider: "grok", voice: grok.id },
      added: existing.grokIds.has(grok.id),
    });
  }
  return rows;
}

/** Keep Scan's distant selection mounted without expanding every preceding catalog row. */
export function visibleAddableVoices(rows: readonly AddableVoice[], count: number, selectedKey: string | null): AddableVoice[] {
  const shown = rows.slice(0, count);
  const selected = rows.find((row) => row.key === selectedKey);
  if (selected && !shown.includes(selected)) shown.push(selected);
  return shown;
}

/** Browse filters beyond provider and search (TASK-2993); unset means any. */
export type VoiceFacetFilter = { gender?: VoiceGender; accent?: string; style?: string; addedOnly?: boolean };

export function filterAddableVoices(
  rows: readonly AddableVoice[],
  { provider, query, gender, accent, style, addedOnly }: { provider: AddProvider | null; query: string } & VoiceFacetFilter,
): AddableVoice[] {
  if (!provider) return [];
  const q = query.trim().toLowerCase();
  return rows.filter((row) =>
    row.provider === provider
    && (!gender || row.gender === gender)
    && (!accent || row.accent === accent)
    && (!style || row.style === style)
    && (!addedOnly || row.added || row.hidden)
    && (!q || `${row.label} ${row.detail} ${row.key}`.toLowerCase().includes(q)));
}

/** Values a facet takes across rows, most common first, for the filter menus. */
export function facetOptions(rows: readonly AddableVoice[], facet: "accent" | "style"): { value: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const value = row[facet];
    if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
  }
  return [...counts].map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}

type PickerVoice = { id: string; provider: string; extras?: Record<string, unknown> };

/**
 * The picker id of a just-added voice, or null when the catalog doesn't list
 * it yet. Moshi matches on path_on_server: a seed voice keeps its seed id
 * (e.g. `vctk-p233-mira`) even when curated under another id.
 */
export function pickerVoiceId(voices: readonly PickerVoice[], added: { provider: AddProvider; id: string; path?: string }): string | null {
  const match = voices.find((v) =>
    v.provider === added.provider
    && (added.provider === "moshi" && added.path ? v.extras?.path_on_server === added.path : v.id === added.id));
  return match?.id ?? null;
}

type CuratedVoice = { id: string; name: string; enabled: boolean; config: unknown };
export type CuratedProviders = {
  moshi: { voices: (CuratedVoice & { config: { path_on_server: string } })[] };
  azure: { voices: CuratedVoice[] };
  grok: { voices: CuratedVoice[] };
  pocket?: { voices: CuratedVoice[] };
};

/** The disabled curated entry this row would duplicate, if any. /v1/tts/voices
 *  hides disabled voices, so Add must re-enable it rather than count it added. */
export function findDisabledVoice(row: AddableVoice, providers: CuratedProviders): CuratedVoice | null {
  return "saved" in row ? null : curatedVoice(row, providers, false);
}

/** The saved voice behind an added or hidden row: its own ID, name and config. */
export function findSavedVoice(row: AddableVoice, providers: CuratedProviders): CuratedVoice | null {
  return row.added || row.hidden ? curatedVoice(row, providers, row.added) : null;
}

function curatedVoice(row: AddableVoice, providers: CuratedProviders, enabled: boolean): CuratedVoice | null {
  const find = (list: readonly CuratedVoice[], match: (v: CuratedVoice) => boolean) =>
    list.find((v) => v.enabled === enabled && match(v)) ?? null;
  if ("saved" in row) return find(providers[row.provider]?.voices ?? [], (v) => v.id === row.saved.id);
  if (row.provider === "moshi") {
    return find(providers.moshi.voices, (v) => (v.config as { path_on_server: string }).path_on_server === row.entry.path);
  }
  if (row.provider === "azure") return find(providers.azure.voices, (v) => v.id === row.azure.id);
  if (row.provider === "grok") return find(providers.grok.voices, (v) => v.id === row.grok.id);
  const id = `pocket:${pocketVoiceId(row.entry)}`;
  return find(providers.pocket?.voices ?? [], (v) => v.id === id);
}
