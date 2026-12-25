import { toAgentFetchableUrl } from "@/lib/taskAttachmentUrls";
import { resolveLlmUrl } from "./llmUrl";
import { isStepType } from "./taskStepValidation";
import type { RegeneratedStep } from "./taskWrites/records";

// Match the utility API's inline-image contract. Never truncate attachments.
const MAX_IMAGES = 32;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
type RegenerationStatus = 400 | 413 | 422 | 502 | 503 | 504;

export class TaskRegenerationError extends Error {
  constructor(message: string, readonly status: RegenerationStatus) {
    super(message);
  }
}

async function inlineImages(sources: readonly string[], origin: string): Promise<string[]> {
  if (sources.length > MAX_IMAGES) {
    throw new TaskRegenerationError(`At most ${MAX_IMAGES} task images are allowed`, 400);
  }
  const images: string[] = [];
  let total = 0;
  for (const [index, source] of sources.entries()) {
    const label = `Image ${index + 1}`;
    const url = typeof source === "string" ? toAgentFetchableUrl(source, origin) : null;
    if (!url || !/^(https?:|data:)/.test(url)) {
      throw new TaskRegenerationError(`${label} is not a fetchable image URL`, 400);
    }
    if (url.startsWith("data:") && url.length > 7_000_100) {
      throw new TaskRegenerationError(`${label} exceeds the 5 MB image limit`, 400);
    }
    let response: Response;
    try {
      const parsed = new URL(url);
      const uploadPrefix = "/api/uploads/serve/";
      if (parsed.origin === new URL(origin).origin && parsed.pathname.startsWith(uploadPrefix)) {
        // Read first-party uploads directly: HTTP self-fetches have no browser
        // session, and must not rely on an unauthenticated upload route.
        const key = parsed.pathname.slice(uploadPrefix.length);
        if (!key || key.includes("..") || key.includes("\\")) throw new Error("Invalid upload key");
        const { getStorage } = await import("@/lib/storage");
        const storage = await getStorage();
        // The upload pipeline always writes this preview. Use it for originals
        // so accepted photos fit both the per-image and aggregate utility caps.
        const original = /^originals\/([a-f0-9]{2}\/[a-f0-9]{2}\/[a-f0-9]{64})\.(?:jpe?g|png|webp|gif)$/i.exec(key);
        const object = await storage.get(original ? `derived/preview_1024/${original[1]}.jpg` : key);
        response = new Response(new Uint8Array(object.body), {
          headers: { "content-type": object.contentType || "application/octet-stream" },
        });
      } else {
        response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      }
    } catch {
      throw new TaskRegenerationError(`${label} could not be downloaded`, 502);
    }
    const mime = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (!response.ok || !mime || !IMAGE_TYPES.has(mime) || !response.body) {
      await response.body?.cancel();
      if (!response.ok) {
        throw new TaskRegenerationError(`${label} could not be downloaded (HTTP ${response.status})`, 502);
      }
      throw new TaskRegenerationError(`${label} must be a JPEG, PNG, WebP or GIF`, 400);
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_IMAGE_BYTES) {
          throw new TaskRegenerationError(`${label} exceeds the 5 MB image limit`, 400);
        }
        if (total + size > MAX_TOTAL_BYTES) {
          throw new TaskRegenerationError(`${label} exceeds the 20 MB total image limit`, 400);
        }
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => {});
      if (error instanceof TaskRegenerationError) throw error;
      throw new TaskRegenerationError(`${label} could not be downloaded`, 502);
    } finally {
      reader.releaseLock();
    }
    if (!size) throw new TaskRegenerationError(`${label} is empty`, 400);
    total += size;
    images.push(`data:${mime};base64,${Buffer.concat(chunks).toString("base64")}`);
  }
  return images;
}

/** The model's plan, checked before it replaces the task's steps: one with nothing in it is refused. */
export function parseTaskPlan(text: string): { title?: string; steps: RegeneratedStep[] } {
  let plan: { title?: unknown; steps?: unknown } | null;
  try {
    plan = JSON.parse(text.replace(/```(?:json)?\s*/g, "").trim());
  } catch {
    throw new TaskRegenerationError("The reply wasn't a task plan. The steps are unchanged; try again.", 502);
  }
  const steps = (Array.isArray(plan?.steps) ? plan.steps : []).flatMap((step: { title?: unknown; type?: unknown } | null) =>
    typeof step?.title === "string" && step.title.trim()
      ? [{ title: step.title.trim(), type: isStepType(step.type) ? step.type : "PLAN" }] : []);
  if (steps.length === 0) {
    throw new TaskRegenerationError("The reply had no steps. The steps are unchanged; try again.", 502);
  }
  const title = typeof plan?.title === "string" ? plan.title.trim() : "";
  return { ...(title && { title }), steps };
}

export async function completeTaskRegeneration(input: {
  prompt: string;
  system: string;
  imageUrls: readonly string[];
  origin: string;
}): Promise<string> {
  const imageUrls = await inlineImages(input.imageUrls, input.origin);
  const llmUrl = await resolveLlmUrl();
  let response: Response;
  try {
    response = await fetch(`${llmUrl}/v1/llm/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(120_000),
      body: JSON.stringify({
        prompt: input.prompt,
        system: input.system,
        image_urls: imageUrls,
        // Omit model: llm-bawt resolves the configured maintenance endpoint.
        caller: "task_regenerate",
        max_tokens: 4096,
        temperature: 0.7,
      }),
    });
  } catch {
    throw new TaskRegenerationError("Utility completion is unavailable or timed out", 502);
  }
  const data = await response.json().catch(() => null) as { content?: unknown; detail?: unknown } | null;
  if (!response.ok) {
    const status = [400, 413, 422, 503, 504].includes(response.status)
      ? response.status as RegenerationStatus : 502;
    const detail = typeof data?.detail === "string" ? data.detail : `Utility completion failed (HTTP ${response.status})`;
    throw new TaskRegenerationError(detail, status);
  }
  if (typeof data?.content !== "string" || !data.content.trim()) {
    throw new TaskRegenerationError("Utility completion returned an empty task plan", 502);
  }
  return data.content;
}
