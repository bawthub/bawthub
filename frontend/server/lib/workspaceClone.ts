/** Bridge-owned clone calls use the central service-bearer transport. */
import {
  createLlmServiceCall,
  defaultLlmServiceDeps,
  type ServiceTokenFailure,
} from "./auth/llmServiceClient";

type CloneFailure = "clone_unavailable" | "clone_timeout" | "clone_bad_response";

export class WorkspaceCloneError extends Error {
  constructor(readonly code: CloneFailure | ServiceTokenFailure) {
    super(code);
  }
}

const call = createLlmServiceCall<CloneFailure>(
  defaultLlmServiceDeps,
  "/workspace",
  {
    unreachable: "clone_unavailable",
    timeout: "clone_timeout",
    badResponse: "clone_bad_response",
    upstream503: new Set(),
  },
  (code) => new WorkspaceCloneError(code),
  { timeoutMs: 130_000, redirect: "error", handledStatuses: new Set([502, 503, 504]) },
);

export const cloneWorkspace = (input: { url: string; name?: string; branch?: string }) =>
  call("POST", "/clone", input);
