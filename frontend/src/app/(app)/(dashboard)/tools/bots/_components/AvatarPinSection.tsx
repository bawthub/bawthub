import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { AvatarThumb } from "@/app/avatar/AvatarThumb";
import { DEFAULT_AVATAR_MODEL, useAvatarStore } from "@/app/useAvatarStore";
import { useAvatarForNow } from "@/lib/avatarForNow";
import { AVATAR_MODEL_PREF_KEY } from "@/lib/avatarModelLive";
import { avatarPins, pinnedAvatar } from "@/lib/avatarPins";
import { usePreferences } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import RetryButton from "../../../tasks/_components/RetryButton";

/** TASK-4741: the avatar a bot wears: the default, or one pinned to it. Saved at once, for the signed-in person. */
export function AvatarPinSection({ slug, name }: { slug: string; name: string }) {
  const prefs = usePreferences();
  const { availableModels: models, modelsLoaded, fetchModels } = useAvatarStore();
  const endForNow = useAvatarForNow((s) => s.end);
  const [asked, setAsked] = useState(false);
  useEffect(() => { void fetchModels().then(() => setAsked(true)); }, [fetchModels]);

  const pin = pinnedAvatar(avatarPins(prefs.get<unknown>(ACCOUNT_PREF_KEYS.avatarPins, null)), slug);
  const defaultPath = prefs.get<string>(AVATAR_MODEL_PREF_KEY, "") || DEFAULT_AVATAR_MODEL;
  const nameOf = (path: string) => models.find((m) => m.path === path)?.name ?? path.split("/").pop() ?? path;
  const save = (path: string | null) => {
    prefs.setEntry(ACCOUNT_PREF_KEYS.avatarPins, slug, path);
    endForNow(slug);
  };

  if (!modelsLoaded) return asked
    ? <div className="flex flex-wrap items-center gap-2 text-label text-white/65">The avatars couldn&apos;t be listed. <RetryButton onRetry={() => void fetchModels(true)} /></div>
    : <p className="text-label text-white/65">Loading avatars…</p>;
  const choices = [
    { path: null, label: `Use default · ${nameOf(defaultPath)}` },
    ...models.map((m) => ({ path: m.path, label: `Pin ${m.name}` })),
  ];
  return (
    <div className="@container space-y-2">
      <p className="text-label leading-snug text-white/65">
        Choose what {name} wears in the browser, overlay and calls. This won&apos;t change other bots.
      </p>
      <div role="group" aria-label={`Avatar for ${name}`} className="grid grid-cols-1 gap-2 @[28rem]:grid-cols-2 @[56rem]:grid-cols-3 @[84rem]:grid-cols-4">
        {choices.map(({ path, label }) => {
          const on = path === pin;
          return (
            <button key={path ?? ""} type="button" aria-pressed={on} disabled={prefs.loading} onClick={() => { if (!on) save(path); }}
              className={`flex min-h-14 min-w-0 items-center gap-3 rounded-xl border px-3 py-1.5 text-left text-body disabled:opacity-50 ${
                on ? "border-cyan-300/40 bg-cyan-400/10 text-cyan-100" : "border-white/10 bg-white/[0.03] text-white/85 hover:bg-white/[0.07]"}`}>
              <AvatarThumb path={path ?? defaultPath} className="h-10 w-10 rounded-xl" />
              <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{label}</span>
              {on && <Check aria-hidden className="h-4 w-4 shrink-0" />}
            </button>
          );
        })}
      </div>
      <p className="text-label leading-snug text-white/65">
        {pin ? `Pinned to ${nameOf(pin)}. Another bot can use it too.` : "Follows the default, even when it changes."}
      </p>
    </div>
  );
}
