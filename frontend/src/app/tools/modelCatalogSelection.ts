import type { ModelAccessPath, ModelEndpoint } from "@/app/tools/api";

export function selectProviderAccessPath(
  accessPaths: ModelAccessPath[],
  endpoints: ModelEndpoint[],
): ModelAccessPath | undefined {
  const activeAccessKeys = new Set(
    endpoints.map((endpoint) => endpoint.access_path_key),
  );
  return (
    accessPaths.find((access) => activeAccessKeys.has(access.key)) ??
    accessPaths[0]
  );
}
