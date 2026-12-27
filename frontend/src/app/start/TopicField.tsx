"use client";

import { useId, type ReactNode } from "react";
import { pickedTopic, REPORT_TOPICS } from "@/lib/topicReports";
import { PRIMARY, SECONDARY, SELECT } from "./styles";
import type { TopicState } from "./useTopicCheck";

/** The text box for a report's topic, saying what the topic finds, with ready-made ones to pick under it. */
export default function TopicField({ value, onChange, check, disabled, picks = true, beside }: {
  value: string;
  onChange: (text: string) => void;
  /** `useTopicCheck(value)`, held by the form so its own button knows a refused topic. */
  check: TopicState;
  disabled?: boolean;
  /** False where the ready-made topics are shown some other way. */
  picks?: boolean;
  /** Another field on the same row. */
  beside?: ReactNode;
}) {
  const id = useId();
  const picked = pickedTopic(value);
  return (
    <div className="space-y-2">
      <div className="flex gap-3">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <label htmlFor={id} className="text-caption text-white/60">Topic</label>
          <input
            id={id} type="text" autoComplete="off" enterKeyHint="done" maxLength={200} placeholder="Any topic" value={value} disabled={disabled}
            aria-describedby={`${id}-says`} aria-invalid={!!check.refused} onChange={(event) => onChange(event.target.value)}
            className={`${SELECT} w-full placeholder:text-white/40`}
          />
        </div>
        {beside}
      </div>
      <p id={`${id}-says`} role="status" className={`min-h-10 break-words text-caption leading-5 ${check.warns ? "text-amber-100/85" : "text-white/55"}`}>{check.says}</p>
      {picks && (
        <div role="group" aria-label="Ready-made topics" className="flex flex-wrap gap-2">
          {REPORT_TOPICS.map((row) => (
            <button
              key={row.id} type="button" aria-pressed={row === picked} disabled={disabled}
              className={row === picked ? PRIMARY : SECONDARY} onClick={() => onChange(row.label)}
            ><span aria-hidden="true">{row.icon}</span>{row.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}
