import { Hono } from "hono";
import type { AppEnv } from "../lib/env";
import { prisma } from "../lib/prisma";
import { fetchKeepList, selectKeepSource, syncKeepSource, uniqueKeepItems } from "../lib/keepImport";
import { contextRequestHost } from "../lib/originRequest";

export const keepImportRoutes = new Hono<AppEnv>();

function sameOrigin(c: import("hono").Context<AppEnv>) {
  const origin = c.req.header("origin");
  const host = contextRequestHost(c);
  try {
    const parsed = new URL(origin || "");
    return parsed.origin === origin && parsed.protocol === "https:" && parsed.host === host;
  } catch { return false; }
}

// Only authenticated, same-origin browser actions may select or import a list.
// A preview GET reads Google but has no BawtHub or Google side effects.
keepImportRoutes.get("/api/tasks/integrations/keep", async (c) => {
  const source = await prisma.keepImportSource.findFirst();
  return c.json({ source: source ? { account: source.account, noteName: source.noteName, noteTitle: source.noteTitle } : null });
});

keepImportRoutes.get("/api/tasks/integrations/keep/preview", async (c) => {
  const name = c.req.query("note");
  if (!name || !/^notes\/[A-Za-z0-9_-]+$/.test(name)) return c.json({ error: "Invalid Keep note" }, 400);
  try {
    const list = await fetchKeepList(name);
    const items = uniqueKeepItems(list.unchecked_items);
    const source = await prisma.keepImportSource.findUnique({ where: { account: list.account } });
    if (source && source.noteName !== name) return c.json({ error: "Another Keep note is selected" }, 409);
    const receipts = source ? await prisma.keepTaskImport.findMany({
      where: { sourceId: source.id, textHash: { in: items.map((i) => i.textHash) } },
      select: { textHash: true, task: { select: { shortId: true } } },
    }) : [];
    const matched = new Map(receipts.map((r) => [r.textHash, r.task?.shortId ?? null]));
    return c.json({ title: list.title, name, account: list.account, selected: Boolean(source),
      items: items.map(({ text, textHash }) => ({ text, state: matched.has(textHash)
        ? matched.get(textHash) ? "imported" : "baselined" : source ? "new" : "baseline_on_select",
        task: matched.get(textHash) ?? null })),
    });
  } catch { return c.json({ error: "Keep preview unavailable" }, 502); }
});

keepImportRoutes.post("/api/tasks/integrations/keep/select", async (c) => {
  if (!sameOrigin(c)) return c.json({ error: "Same-origin HTTPS required" }, 403);
  const name = (await c.req.json().catch(() => ({})) as { note?: string }).note;
  if (!name || !/^notes\/[A-Za-z0-9_-]+$/.test(name)) return c.json({ error: "Invalid Keep note" }, 400);
  try {
    const list = await fetchKeepList(name);
    return c.json(await selectKeepSource(list));
  } catch { return c.json({ error: "Could not select Keep list; another list may be selected" }, 409); }
});

keepImportRoutes.post("/api/tasks/integrations/keep/sync", async (c) => {
  if (!sameOrigin(c)) return c.json({ error: "Same-origin HTTPS required" }, 403);
  const source = await prisma.keepImportSource.findFirst();
  if (!source) return c.json({ error: "Select a Keep list first" }, 409);
  try {
    const list = await fetchKeepList(source.noteName);
    if (list.account !== source.account) return c.json({ error: "Connected account changed" }, 409);
    return c.json(await syncKeepSource(list));
  } catch { return c.json({ error: "Keep sync unavailable; some items may have been imported. Retry to continue." }, 502); }
});
