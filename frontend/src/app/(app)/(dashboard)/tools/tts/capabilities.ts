// restart_configured: the backend holds the llm-bawt service token the fenced
// restart route needs (TASK-1171).
export type Capabilities = {
  mode: string;
  mode_source: string;
  restart_configured: boolean;
};

/**
 * Parse the /v1/tts/admin/capabilities response. A 4xx/5xx body is an error,
 * not capabilities — reading it as such left restart_configured undefined and
 * the page blamed a missing service token instead of showing the real failure.
 */
export async function readCapabilities(response: Response): Promise<Capabilities> {
  if (!response.ok) {
    const text = await response.text().catch(() => "");
    let detail: unknown = text;
    try {
      detail = (JSON.parse(text) as { detail?: unknown }).detail ?? text;
    } catch {
      // plain-text body
    }
    const message = typeof detail === "string" && detail.trim() ? detail.trim() : "";
    throw new Error(`TTS capabilities failed (${response.status})${message ? `: ${message}` : ""}`);
  }
  return (await response.json()) as Capabilities;
}
