"use client";

import type { ReactNode } from "react";

import { ModelPickerModal } from "@/app/models/ModelPickerModal";
import { JOB_MODEL_NOTE, type JobModel } from "@/app/tools/jobModel";
import type { ModelEndpoint } from "@/lib/api-types";

/** The model picker for the default background-jobs model, wherever it is changed. */
export function JobModelPicker({ jobs, more, onAddModel, onClose, onChange }: {
  jobs: JobModel;
  /** Where to go for more, where the screen has such a place. */
  more?: ReactNode;
  onAddModel?: () => void;
  onClose: () => void;
  onChange: (endpoint: ModelEndpoint) => void;
}) {
  return <ModelPickerModal open mode="endpoint" onClose={onClose}
    value={jobs.endpoint?.id ?? null}
    onChange={(endpoint) => { if (endpoint) onChange(endpoint); }}
    endpoints={jobs.endpoints}
    subtitle="Default for background jobs"
    headerNote={JOB_MODEL_NOTE}
    currentLabel={jobs.ref || null}
    confirmsCurrent
    onAddModel={onAddModel}
    footerNote={<>{jobs.reach ? <span className="mb-1 block text-[var(--text-secondary)]">{jobs.reach}</span> : null}Subscriptions can&apos;t run background jobs.{more}</>}
  />;
}
