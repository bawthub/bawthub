import { clockLabel, pickedTopic, REPORT_TOPICS, reportTimes } from "@/lib/topicReports";
import { RadioGroup } from "@/lib/ui/RadioGroup";
import ReportSources from "@/app/start/ReportSources";
import { SELECT } from "@/app/start/styles";
import TopicField from "@/app/start/TopicField";
import type { TopicState } from "@/app/start/useTopicCheck";
import { reportCostLine, reportZones, type FirstJobDraft } from "./firstJob";

const NOTHING = "nothing";
const OPTIONS = [
  ...REPORT_TOPICS.map((topic) => ({ value: topic.label as string, label: topic.label, icon: topic.icon, description: topic.about })),
  { value: NOTHING, label: "Nothing yet", icon: "💬", description: "No daily report for now. You can pick a topic later.", apart: true },
];

/** What the first bot keeps an eye on, and when it reports. */
export function FirstJobStep({ value, onChange, check, use, disabled }: {
  value: FirstJobDraft;
  onChange: (next: FirstJobDraft) => void;
  check: TopicState;
  use: { report: string } | null;
  disabled?: boolean;
}) {
  return (
    <>
      <section className="space-y-3">
        <TopicField picks={false} value={value.topic ?? ""} check={check} disabled={disabled}
          onChange={(topic) => onChange({ ...value, topic: topic || undefined })} />
        <RadioGroup cards label="Ready-made topics" options={OPTIONS} disabled={disabled}
          value={value.topic === null ? NOTHING : pickedTopic(value.topic ?? "")?.label ?? null}
          onChange={(topic) => onChange({ ...value, topic: topic === NOTHING ? null : topic })} />
      </section>
      {value.topic !== null && (
        <section className="space-y-2">
          <h3 className="text-title font-semibold text-white/85">When</h3>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-body text-white/70">
            <span>Every day at</span>
            <select aria-label="Report time" className={SELECT} disabled={disabled} value={value.local_time}
              onChange={(event) => onChange({ ...value, local_time: event.target.value })}>
              {reportTimes(value.local_time).map((time) => <option key={time} value={time}>{clockLabel(time)}</option>)}
            </select>
            <span className="inline-flex min-w-0 max-w-full items-center gap-3">in
              <select aria-label="Time zone" className={SELECT} disabled={disabled} value={value.timezone}
                onChange={(event) => onChange({ ...value, timezone: event.target.value })}>
                {reportZones(value.timezone).map((zone) => <option key={zone.id} value={zone.id}>{zone.label}</option>)}
              </select>
            </span>
          </div>
          <p className="text-caption leading-5 text-white/55">{reportCostLine(use)}</p>
          <ReportSources link={false} />
        </section>
      )}
    </>
  );
}
