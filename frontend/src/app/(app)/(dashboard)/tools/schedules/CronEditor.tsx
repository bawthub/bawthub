import Cron from "react-cron-generator";
import cronstrue from "cronstrue";
import { useState } from "react";

export function CronDescription({ expression }: { expression: string }) {
  let description: string;
  try { description = cronstrue.toString(expression, { use24HourTimeFormat: true, dayOfWeekStartIndexZero: true, logicalAndDayFields: false }); }
  catch { description = "Enter a valid five-field Unix expression."; }
  return <p className="text-body text-white/70">{description}</p>;
}
export default function CronEditor({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const [preset, setPreset] = useState(value);
  return <div className="schedule-cron space-y-3">
    <Cron value={preset} onChange={(expression) => setPreset(expression)} isUnix={true} showResultText={false} showResultCron={false} options={{ headers: ["DAILY", "WEEKLY", "MONTHLY"] }} />
    <CronDescription expression={preset} />
    <button type="button" className="schedule-button" onClick={() => onChange(preset)}>Apply preset</button>
  </div>;
}
