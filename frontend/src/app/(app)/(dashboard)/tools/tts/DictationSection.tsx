import { Switch } from "@/lib/ui/Switch";
import { usePreference } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import { useShellDictation } from "@/app/dictation/useShellDictation";
import SettingRow from "../settings/_components/SettingRow";

/** TASK-4823: each user's own choice, so it is here for everyone, not only admins. */
export default function DictationSection() {
  const [on, setOn] = usePreference(ACCOUNT_PREF_KEYS.dictationAutoSend, false);
  const { canAutoSend } = useShellDictation();
  return (
    <section aria-labelledby="dictation-heading" className="rounded-xl border border-white/10 bg-black/20 px-3 pt-3 sm:px-4">
      <h2 id="dictation-heading" className="text-body font-semibold text-white">Dictation</h2>
      <SettingRow
        label="Send after I stop speaking"
        description="Dictation only. You have 3 seconds to cancel or keep talking. Off by default."
        warning={canAutoSend ? undefined : "This phone's app is too old for it. Update the app first; until then you press Send yourself here."}
        className="!py-3"
      >
        <Switch words label="Send after I stop speaking" on={on} onChange={setOn} />
      </SettingRow>
    </section>
  );
}
