/** TASK-4766: the outside AI companies llm-bawt lists, and telling open windows when they change. */
import { parseOutsideAi, type OutsideAiCompany } from "@/lib/outsideAi";
import { llmFetch } from "./llmFetch";
import { publishOutsideAiChanged } from "./taskWrites/publish";

/** Null on an older llm-bawt, which has no list. */
export async function readOutsideAi(): Promise<OutsideAiCompany[] | null> {
  const response = await llmFetch(null, "/v1/outside-ai");
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`llm-bawt outside AI list returned HTTP ${response.status}`);
  const companies = parseOutsideAi(await response.json());
  if (!companies) throw new Error("malformed llm-bawt outside AI list");
  return companies;
}

let lastSent: string | null = null;

/** After a change in llm-bawt: read the list again and send it out if it differs. The first one always goes out. */
export async function refreshOutsideAi(read = readOutsideAi, publish = publishOutsideAiChanged): Promise<void> {
  const companies = await read();
  if (!companies) return;
  const signature = JSON.stringify(companies);
  if (signature === lastSent) return;
  lastSent = signature;
  await publish(companies);
}
