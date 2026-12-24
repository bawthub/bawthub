/**
 * TASK-3838: the call menu's Speech speed for a Moshi voice. Moshi has no speed
 * of its own per call: the speed is saved on the voice, the same one the voice
 * lists set, so it applies wherever that voice speaks.
 */
import { useEffect, useRef, useState } from "react";
import { createTtsSettingsApi } from "@/app/(app)/(dashboard)/tools/tts/ttsSettingsApi";
import { useBackendServerUrl } from "../useBackendServerUrl";
import { ROW_SELECT, SettingRow } from "./callSettings";
import { saveMoshiSpeed, speakingRow } from "./voice/useRenameVoice";
import { savedSpeedChoices } from "./voice/VoiceRowForms";

/** Mount with `key={path}`: another voice starts over. */
export function SavedVoiceSpeedRow({ path, botLabel }: { path: string; botLabel: string }) {
  const url = useBackendServerUrl();
  /** Undefined while loading; null when this voice isn't saved, so it has no speed to keep. */
  const [voice, setVoice] = useState<{ id: string; name: string; speed: number } | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const saves = useRef(Promise.resolve());
  const latest = useRef(0);

  useEffect(() => {
    if (!url) return;
    let live = true;
    createTtsSettingsApi(url).getConfig().then((config) => {
      const row = speakingRow(config.providers.moshi.voices, path);
      if (live) setVoice(row && { id: row.id, name: row.name, speed: row.config.speed ?? 1 });
    }).catch((err: Error) => { if (live) setError(`Couldn't read this voice's speed: ${err.message}`); });
    return () => { live = false; };
  }, [url, path]);

  const pick = (speed: number) => {
    if (!url || !voice) return;
    const mine = ++latest.current;
    const before = voice;
    setError(null);
    setVoice({ ...voice, speed });
    // One at a time, so the last pick is the one that stays saved.
    saves.current = saves.current.then(async () => {
      try {
        await saveMoshiSpeed(url, before.id, speed);
      } catch (err) {
        if (mine !== latest.current) return;
        setError(`Speed not saved: ${(err as Error).message}`);
        // An earlier pick may have failed too, so show what is really saved.
        const row = await createTtsSettingsApi(url).getConfig().then((config) => speakingRow(config.providers.moshi.voices, path), () => null);
        if (mine === latest.current) setVoice(row ? { id: row.id, name: row.name, speed: row.config.speed ?? 1 } : before);
      }
    });
  };

  if (voice === null) return null;
  return (
    <>
      <SettingRow label="Speech speed" hint={`Changes ${voice?.name ?? "this voice"} everywhere it speaks, not just on this call. Applies from ${botLabel}'s next reply.`}>
        <select aria-label="Speech speed" value={voice?.speed ?? ""} disabled={!voice} onChange={(e) => pick(Number(e.target.value))} className={ROW_SELECT}>
          {!voice && <option value="">{error ? "Unavailable" : "Loading…"}</option>}
          {voice && savedSpeedChoices(voice.speed).map((s) => <option key={s} value={s}>{s === 1 ? "Normal" : `${s}×`}</option>)}
        </select>
      </SettingRow>
      {error && <p role="alert" className="px-4 pb-2 text-caption text-rose-200">{error}</p>}
    </>
  );
}
