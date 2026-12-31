import { useQuery, useQueryClient } from "@tanstack/react-query";

import { refreshJobModel, useJobModel, type JobModel } from "@/app/tools/jobModel";
import { requestJson } from "@/lib/apiClient";

/**
 * The background-jobs model for the start page; null while it isn't known.
 *
 * The server picks one when it is first needed, so on a new install the setting
 * can still be empty although a model is there. Asking which model the bot's
 * jobs use makes it pick now, and "Off" is only said once it found none. When
 * that check fails, the model stays unknown.
 */
export function useStartJobModel(bot: string | undefined): JobModel | null {
  const client = useQueryClient();
  const jobs = useJobModel();
  const unset = jobs.state === "ready" && !jobs.ref;
  const asked = useQuery({
    queryKey: ["start", "job-model", bot],
    queryFn: async () => {
      await requestJson(`/api/v1/bots/${encodeURIComponent(bot ?? "")}/job-model`);
      await refreshJobModel(client);
      return true;
    },
    enabled: unset && !!bot,
    staleTime: 10_000,
    retry: false,
  });
  return unset && !asked.isSuccess ? null : jobs;
}
