/**
 * Azure voice catalog (/v1/tts/voices?provider=azure&all=true): the row shape,
 * tier grouping and the fetch, shared by the TTS admin browser and the chat
 * Add voice sheet (TASK-1797).
 */

export type AzureCatalogVoice = {
  id: string;
  name: string | null;
  provider: string;
  description: string | null;
  extras: {
    locale?: string;
    gender?: string;
    voice_type?: string;
    sample_rate_hertz?: number;
    // Comma-separated list of Azure express-as style names for this voice
    // (cheerful, sad, newscast, ...). Empty when the voice has no styles.
    style_list?: string;
    // TASK-176: comma-separated list of role names accepted by
    // mstts:express-as. Empty for voices that ignore role overrides.
    role_list?: string;
    // True when the voice's catalog entry has a non-empty RolePlayList.
    supports_role?: boolean;
    status?: string;
  };
};

export const AZURE_TIER_ORDER: ReadonlyArray<{ key: string; label: string }> = [
  { key: "dragon-hd-omni", label: "Dragon HD Omni" },
  { key: "dragon-hd", label: "Dragon HD" },
  { key: "multilingual", label: "Multilingual" },
  { key: "neural-hd", label: "Neural HD" },
  { key: "neural", label: "Neural" },
];

export function azureTierOf(v: AzureCatalogVoice): string {
  const id = v.id;
  if (id.includes(":DragonHDOmni")) return "dragon-hd-omni";
  if (id.includes(":DragonHD")) return "dragon-hd";
  if (id.endsWith("MultilingualNeural")) return "multilingual";
  if (v.extras.voice_type === "NeuralHD") return "neural-hd";
  return "neural";
}

export async function fetchAzureCatalog(backendServerUrl: string, refresh = false): Promise<AzureCatalogVoice[]> {
  const r = await fetch(
    `${backendServerUrl}/v1/tts/voices?provider=azure&all=true${refresh ? "&refresh=true" : ""}`,
    { cache: "no-store" },
  );
  if (!r.ok) throw new Error(`Azure catalog failed (HTTP ${r.status})`);
  const payload = (await r.json()) as { voices?: AzureCatalogVoice[] };
  return payload.voices ?? [];
}
