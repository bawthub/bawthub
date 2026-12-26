import { readJson } from "@/lib/apiClient";

// restart_configured: the backend holds the llm-bawt service token the fenced
// restart route needs (TASK-1171).
export type Capabilities = {
  mode: string;
  mode_source: string;
  restart_configured: boolean;
};

/**
 * Parse the /v1/tts/admin/capabilities response. A 4xx/5xx body is an error,
 * not capabilities: reading it as such left restart_configured undefined and
 * the page blamed a missing service token instead of showing the real failure.
 */
export const readCapabilities = (response: Response) => readJson<Capabilities>(response, "TTS capabilities failed");
