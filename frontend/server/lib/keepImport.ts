import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "./prisma";
import { resolveLlmUrl } from "./llmUrl";
import { TaskUpdateHandler } from "./taskWrites/handler";

const KEEP_ACTOR = { actorType: "system", actorId: "google-keep" } as const;

interface KeepList {
  name: string;
  title: string;
  account: string;
  unchecked_items: string[];
}

export function keepTextHash(text: string): string {
  // Exact post-trim bytes. One text in a note = one logical import; no item IDs exist.
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function uniqueKeepItems(items: string[]): Array<{ text: string; textHash: string }> {
  const seen = new Set<string>();
  return items.filter((text) => typeof text === "string" && text.trim()).map((raw) => {
    const text = raw.trim();
    return { text, textHash: keepTextHash(text) };
  }).filter((entry) => {
    if (seen.has(entry.textHash)) return false;
    seen.add(entry.textHash);
    return true;
  });
}

export async function fetchKeepList(noteName: string): Promise<KeepList> {
  if (!/^notes\/[A-Za-z0-9_-]+$/.test(noteName)) throw new Error("Invalid Keep note name");
  const base = await resolveLlmUrl();
  const response = await fetch(`${base}/v1/integrations/google-keep/notes/${noteName.slice(6)}`, {
    cache: "no-store", signal: AbortSignal.timeout(25000),
  });
  if (!response.ok) throw new Error(`Keep read failed (${response.status})`);
  const data = await response.json() as KeepList;
  if (data.name !== noteName || !data.account || !Array.isArray(data.unchecked_items)) {
    throw new Error("Invalid Keep list response");
  }
  return data;
}

export async function selectKeepSource(note: KeepList) {
  const items = uniqueKeepItems(note.unchecked_items);
  return prisma.$transaction(async (tx) => {
    // pg_advisory_xact_lock returns void, which $queryRaw cannot deserialize.
    await tx.$queryRaw`SELECT true AS locked FROM pg_advisory_xact_lock(907, 1)`;
    // Source is one list per configured Google account. Selecting a different
    // list after initial setup requires explicit disconnect/reset, not silent reroute.
    const existing = await tx.keepImportSource.findUnique({ where: { account: note.account } });
    if (existing && existing.noteName !== note.name) throw new Error("A different Keep list is already selected");
    const source = existing ?? await tx.keepImportSource.create({
      data: { account: note.account, noteName: note.name, noteTitle: note.title },
    });
    if (!existing && items.length) {
      await tx.keepTaskImport.createMany({
        data: items.map(({ text, textHash }) => ({ sourceId: source.id, textHash, content: text })),
        skipDuplicates: true,
      });
    }
    return { account: source.account, noteName: source.noteName, noteTitle: source.noteTitle,
      baselined: existing ? 0 : items.length };
  }, { timeout: 15000 });
}

export async function syncKeepSource(note: KeepList) {
  const items = uniqueKeepItems(note.unchecked_items);
  let created = 0;
  let seen = 0;
  const tasks: Array<{ id: string; shortId: string }> = [];
  for (const { text, textHash } of items) {
    // Serialize claim + task creation across dev/prod workers; a process-local
    // mutex would permit duplicate task creation after concurrent sync requests.
    // The task, its audit and the import receipt commit together, or none does.
    const result = await TaskUpdateHandler.run(KEEP_ACTOR, async (ctx) => {
      const { tx } = ctx;
      await tx.$queryRaw`SELECT true AS locked FROM pg_advisory_xact_lock(907, 1)`;
      const source = await tx.keepImportSource.findUnique({ where: { account: note.account } });
      if (!source || source.noteName !== note.name) throw new Error("Keep source not selected");
      const receipt = await tx.keepTaskImport.findUnique({
        where: { sourceId_textHash: { sourceId: source.id, textHash } },
      });
      if (receipt) return null;
      // createTask allocates the TASK-N under the shared allocation lock (TASK-2207).
      const task = await ctx.createTask({
        title: text.slice(0, 1024),
        description: `Imported from Google Keep list: ${note.title || note.name}\nSource: ${note.name}\nOriginal item: ${text}`,
        status: "QUEUED", planned: false, agentBotId: null,
        createdMeta: { source: "google-keep", noteName: note.name, textHash },
      });
      await tx.keepTaskImport.create({ data: { sourceId: source.id, textHash, content: text, taskId: task.id } });
      return { id: task.id, shortId: task.shortId };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15000 });
    if (result) { created++; tasks.push(result); }
    else seen++;
  }
  return { created, seen, tasks, remaining: items.length };
}
