import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/lib/ui";
import { integrationError, integrationsApi, type SpeakerList } from "./api";

const fieldClass = "@container min-w-0 space-y-2 border-t border-white/[0.08] pt-4";
const words = (e: unknown) => (e instanceof Error ? e.message : "The speakers couldn't be saved. Try again.");
const sameChoice = (a: string[], b: string[]) => a.length === b.length && a.every((id) => b.includes(id));

/**
 * The announcement speakers of the connected Home Assistant. The card's own
 * Save button saves them, so this holds the choice and never saves by itself.
 * `home` is the saved connection's address, or null while there is none.
 */
export function useAnnouncementSpeakers(home: string | null) {
  const [list, setList] = useState<SpeakerList | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [shownHome, setShownHome] = useState(home);
  const latest = useRef(0);

  if (home !== shownHome) {
    // Another home's speakers must not stay on screen while this one's load.
    setShownHome(home);
    setList(null); setChosen([]); setFailure(null); setResult(null); setRetrying(false);
  }

  const show = useCallback((next: SpeakerList) => {
    setList(next); setChosen(next.allowed); setFailure(next.error ? integrationError(next.error) : null);
  }, []);

  /** Reads the list again, and says whether Home Assistant answered; `keep` holds on to choices not saved yet. */
  const load = useCallback((keep = false): Promise<boolean> => {
    const turn = ++latest.current;
    return integrationsApi.speakers().then((next) => {
      if (turn === latest.current) {
        if (keep) { setList(next); setFailure(next.error ? integrationError(next.error) : null); } else show(next);
      }
      return !next.error;
    }, () => {
      if (turn === latest.current) setFailure("The speakers couldn't be loaded.");
      return false;
    });
  }, [show]);

  const retry = async () => {
    setRetrying(true);
    await load(!!list);
    setRetrying(false);
  };

  useEffect(() => {
    latest.current++; // An answer still on its way is about the previous home.
    if (home) void load();
  }, [home, load]);

  const dirty = !!home && !!list && !sameChoice(chosen, list.allowed);

  /** Saves the choice; the outcome shows in the field. False when it failed. */
  const save = async (): Promise<boolean> => {
    if (!list) return false;
    setResult(null);
    latest.current++;
    try {
      const next = await integrationsApi.saveSpeakers(chosen, list.home);
      show(next);
      setResult({ ok: true, text: next.allowed.length ? "Speakers saved." : "Announcements are off." });
      return true;
    } catch (e) { setResult({ ok: false, text: words(e) }); return false; }
  };

  const toggle = (id: string) => {
    setResult(null);
    setChosen((now) => (now.includes(id) ? now.filter((other) => other !== id) : [...now, id]));
  };

  return { list, chosen, failure, result, retrying, dirty, load, retry, save, toggle };
}

export default function AnnouncementSpeakers({ state, disabled, readdressed }: {
  state: ReturnType<typeof useAnnouncementSpeakers>; disabled: boolean;
  /** The address box differs from the saved home these speakers belong to. */
  readdressed: boolean;
}) {
  const { list, chosen, failure, result, retrying, dirty, retry, toggle } = state;
  if (readdressed) return <fieldset className={fieldClass}>
    <legend className="sr-only">Announcement speakers</legend>
    <span aria-hidden className="text-body font-medium text-white/85">Announcement speakers</span>
    <p role="status" className="text-caption leading-relaxed text-white/60">Save the new address first, then choose speakers for that home.{dirty ? " The speaker changes you haven't saved won't carry over." : ""}</p>
  </fieldset>;

  const speakers = list?.speakers ?? [];
  const nameCount = new Map<string, number>();
  for (const { name } of speakers) nameCount.set(name, (nameCount.get(name) ?? 0) + 1);
  const saved = !list ? null : list.allowed.length ? `${list.allowed.length} allowed` : "Off";

  return <fieldset className={fieldClass} aria-describedby="announcement-speakers-hint">
    <legend className="sr-only">Announcement speakers</legend>
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <span aria-hidden className="text-body font-medium text-white/85">Announcement speakers</span>
      {saved && <span className="text-caption text-white/60">{saved}</span>}
      {dirty && <span role="status" className="text-caption text-amber-200">Unsaved changes</span>}
    </div>
    <p id="announcement-speakers-hint" className="text-caption leading-relaxed text-white/60">Choose where bots can speak aloud. Leave all unchecked to turn announcements off.</p>
    {list?.problem && <p role="status" className="rounded-xl border border-amber-300/20 bg-amber-400/5 p-3 text-caption leading-relaxed text-amber-100">{list.problem}</p>}
    {!list && !failure && <p role="status" className="text-caption text-white/60">Looking for speakers…</p>}
    {speakers.length > 0 && <ul className="grid gap-x-4 @[32rem]:grid-cols-2">
      {speakers.map((speaker) => {
        // Two speakers may share a name; the entity ID tells them apart.
        const detail = [
          (nameCount.get(speaker.name) ?? 0) > 1 ? speaker.entity_id : null,
          speaker.available || failure ? null : "Unavailable",
        ].filter(Boolean).join(" · ");
        return <li key={speaker.entity_id} className="min-w-0">
          <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg px-2 py-1.5 text-body text-white/85 hover:bg-white/[0.04]">
            <input type="checkbox" className="size-4 shrink-0 accent-sky-400" checked={chosen.includes(speaker.entity_id)}
              disabled={disabled} onChange={() => toggle(speaker.entity_id)} />
            <span className="min-w-0 flex-1">
              <span className="block [overflow-wrap:anywhere]">{speaker.name}</span>
              {detail && <span className="block text-caption text-white/60 [overflow-wrap:anywhere]">{detail}</span>}
            </span>
          </label>
        </li>;
      })}
    </ul>}
    {list && !failure && speakers.length === 0 && <p role="status" className="text-caption leading-relaxed text-white/60">Home Assistant has no speakers that can play announcements. Add one there, then reload this page.</p>}
    {failure && <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-amber-300/20 bg-amber-400/5 p-3 text-caption leading-relaxed text-amber-100">
      <p className="min-w-0 flex-1 basis-52">{failure}{list && list.allowed.length > 0 ? " Your saved speakers are kept, and you can still remove them." : ""}</p>
      <Button type="button" variant="secondary" size="lg" loading={retrying} disabled={disabled || retrying} onClick={() => void retry()}>Retry</Button>
    </div>}
    {result && <p role={result.ok ? "status" : "alert"} className={result.ok ? "text-caption text-emerald-200" : "rounded-xl border border-red-300/20 bg-red-400/5 p-3 text-caption leading-relaxed text-red-200"}>{result.text}</p>}
  </fieldset>;
}
