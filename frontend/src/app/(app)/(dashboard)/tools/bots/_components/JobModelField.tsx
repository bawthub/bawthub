import { useQuery } from "@tanstack/react-query";
import { useJobEndpoints } from "@/app/tools/jobModel";
import { requestJson } from "@/lib/apiClient";
import type { ModelEndpoint } from "@/lib/api-types";
import { Notice, Select } from "@/lib/ui";
import type { JobModelSource } from "../_lib/types";

interface JobModelOption { ref: string | null; name: string | null; problem: string | null }
interface BotJobModel { choice: JobModelSource; shared: JobModelOption; own: JobModelOption }

/** Which model does the bot's background jobs: the shared one, or its own (TASK-4776). */
export function JobModelField({ slug, value, onChange, model, savedEndpointId }: {
  slug: string;
  value: JobModelSource;
  onChange: (value: JobModelSource) => void;
  /** The model picked in the form, saved or not; undefined while the list loads. */
  model: ModelEndpoint | null | undefined;
  savedEndpointId: number | null | undefined;
}) {
  // A local bot's shared model depends on its own, so a newly saved model asks again.
  const shared = useQuery({
    queryKey: ["bot-job-model", slug, savedEndpointId ?? null],
    queryFn: () => requestJson<BotJobModel>(`/api/v1/bots/${encodeURIComponent(slug)}/job-model`),
  }).data?.shared;
  const jobs = useJobEndpoints();
  const checking = model === undefined || jobs.isPending;
  const ownProblem = checking ? "Checking whether this bot's model can run background jobs…"
    : !model ? "This bot has no model yet."
      : jobs.data?.some((endpoint) => endpoint.id === model.id) ? null
        : !jobs.data ? "Couldn't check whether this bot's model can run background jobs."
          : model.auth_mechanism === "oauth" ? "This bot uses a subscription sign-in, so it can't run background jobs."
            : "This bot's model can't run background jobs.";
  // Why nothing is done at all, with what turns it back on.
  const skipped = value === "shared" ? shared?.problem && `${shared.problem}.`
    : ownProblem && !checking && jobs.data
      ? `${ownProblem} Its summaries, titles and dictation cleanup are skipped until you change its model or choose the shared one.`
      : null;
  const named = (label: string, name: string | null | undefined) => name ? `${label} (${name})` : label;

  return (
    <div className="block">
      <span className="text-caption text-white/50">Background jobs</span>
      <Select
        value={value}
        onChange={(next) => onChange(next as JobModelSource)}
        options={[
          { value: "shared", label: named("Shared job model", shared?.name), wrap: true },
          { value: "own", label: named("This bot's own model", model?.display_name || model?.model_key), wrap: true, disabled: ownProblem !== null },
        ]}
        ariaLabel="Background jobs"
        size="sm"
        className="mt-0.5"
      />
      {skipped ? (
        <Notice tone="warning" size="sm" live className="mt-1">{skipped}</Notice>
      ) : (
        <p className="mt-1 text-caption text-[var(--text-secondary)]">
          This model writes summaries and titles and cleans up dictation. Some models refuse or reword intimate content.
          {value === "own" ? " There's no backup model. Pictures won't get captions." : ""}
        </p>
      )}
      {ownProblem && value === "shared" ? (
        <p className="mt-1 text-caption text-[var(--text-secondary)]">{ownProblem}</p>
      ) : null}
    </div>
  );
}
