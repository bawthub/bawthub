import { useQuery } from "@tanstack/react-query";
import { runtimeHarnesses } from "@/app/models/endpointOptions";
import { toolsApi } from "@/app/tools/api";

/** The kinds of bot this server runs: Chat and its agent runtimes. */
export function useRuntimeKeys(): { keys: string[]; loaded: boolean } {
  const { data, isSuccess } = useQuery({
    queryKey: ["model-catalog", "harnesses"],
    queryFn: () => toolsApi.getModelHarnesses(),
  });
  return { keys: runtimeHarnesses(data?.harnesses ?? []).map((harness) => harness.key as string), loaded: isSuccess };
}
