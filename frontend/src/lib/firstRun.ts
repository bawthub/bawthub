/** TASK-4073: the first run as llm-bawt's GET /v1/setup/first-run shows it. */

export interface InstallFacts {
  system?: string;
  processor?: string;
  memory_gb?: number;
  disk_free_gb?: number;
  graphics?: string;
  graphics_memory_gb?: number;
  graphics_usable?: boolean;
  account?: string;
}

export interface FirstRun {
  started: { bot_id: string; user_id: string; topic: string | null; at: string } | null;
  facts: InstallFacts;
}

export async function fetchFirstRun(): Promise<FirstRun> {
  const response = await fetch("/api/chat/proxy/v1/setup/first-run", { cache: "no-store" });
  if (!response.ok) throw new Error("Couldn’t load what BawtHub found on this computer.");
  const body = await response.json() as Partial<FirstRun>;
  return { started: body.started ?? null, facts: body.facts ?? {} };
}
