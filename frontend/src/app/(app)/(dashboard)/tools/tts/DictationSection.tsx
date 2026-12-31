import { Switch } from "@/lib/ui/Switch";
import { useAutoSendSetting } from "@/app/dictation/useAutoSendSetting";
import SettingRow from "../settings/_components/SettingRow";

/** TASK-4823: each user's own choice, so it is here for everyone, not only admins. */
export default function DictationSection() {
  const { label, hint, warning, on, setOn } = useAutoSendSetting();
  return (
    <section aria-labelledby="dictation-heading" className="rounded-xl border border-white/10 bg-black/20 px-3 pt-3 sm:px-4">
      <h2 id="dictation-heading" className="text-body font-semibold text-white">Dictation</h2>
      <SettingRow label={label} description={hint} warning={warning} className="!py-3">
        <Switch words label={label} on={on} onChange={setOn} />
      </SettingRow>
    </section>
  );
}
