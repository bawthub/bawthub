/** Avatar settings, bone maps, presets, animations, models and model photos. */
import { parseSettingsChange } from "@/lib/avatarSettings";
import { parseBoneMappingChange } from "@/lib/boneMappingChange";
import { saveAvatarSettings, saveBoneMapping } from "../lib/avatarSettingsStore";
import { avatarModelsDir, avatarPhotosDir, readAvatarNames, writeAvatarNames } from "../lib/avatarAssets";
import { Hono } from "hono";
import fs from "node:fs";
import { writeFile, mkdir, unlink, rmdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { prisma } from "../lib/prisma";
import type { AppEnv } from "../lib/env";
import { imageUploadLimit } from "../middleware/imageUploadLimit";

export const avatarRoutes = new Hono<AppEnv>();

// -- Settings --
avatarRoutes.get("/api/avatar/settings", async (c) => {
  const modelPath = c.req.query("modelPath");
  if (!modelPath) return c.json({ error: "modelPath is required" }, 400);
  const settings = await prisma.avatarSettings.findUnique({ where: { modelPath } });
  return c.json(settings ?? {});
});

avatarRoutes.put("/api/avatar/settings", async (c) => {
  const body = await c.req.json().catch(() => null) as { modelPath?: unknown } | null;
  if (typeof body?.modelPath !== "string" || !body.modelPath) return c.json({ error: "modelPath is required" }, 400);
  const change = parseSettingsChange(body);
  if (typeof change === "string") return c.json({ error: change }, 400);
  return c.json(await saveAvatarSettings(body.modelPath, change));
});

// -- Bone Mapping --
avatarRoutes.get("/api/avatar/bone-mapping", async (c) => {
  const modelPath = c.req.query("modelPath");
  if (!modelPath) return c.json({ error: "modelPath is required" }, 400);
  const record = await prisma.boneMapping.findUnique({ where: { modelPath } });
  return c.json(record ?? {});
});

avatarRoutes.put("/api/avatar/bone-mapping", async (c) => {
  const body = await c.req.json().catch(() => null) as { modelPath?: unknown } | null;
  if (typeof body?.modelPath !== "string" || !body.modelPath) return c.json({ error: "modelPath is required" }, 400);
  const change = parseBoneMappingChange(body);
  if (typeof change === "string") return c.json({ error: change }, 400);
  return c.json(await saveBoneMapping(body.modelPath, change));
});

// -- Presets --
/** A preset's short description (what it wears), trimmed; blank clears it. */
const presetDescription = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, 300) : null;

avatarRoutes.get("/api/avatar/presets", async (c) => {
  const modelPath = c.req.query("modelPath");
  if (!modelPath) return c.json({ error: "modelPath is required" }, 400);
  const presets = await prisma.avatarSettingsPreset.findMany({ where: { modelPath }, orderBy: { sortOrder: "asc" } });
  return c.json(presets);
});

avatarRoutes.post("/api/avatar/presets", async (c) => {
  try {
    const body = await c.req.json();
    const { modelPath, name, description, meshVisibility, morphOverrides, materialOverrides, sortOrder } = body;
    if (!modelPath || !name) return c.json({ error: "modelPath and name are required" }, 400);
    const preset = await prisma.avatarSettingsPreset.create({
      data: { modelPath, name, description: presetDescription(description), meshVisibility: meshVisibility ?? {}, morphOverrides: morphOverrides ?? {}, materialOverrides: materialOverrides ?? undefined, sortOrder: sortOrder ?? 0 },
    });
    return c.json(preset, 201);
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2002") {
      return c.json({ error: "A preset with that name already exists for this model" }, 409);
    }
    return c.json({ error: "Failed to create preset" }, 500);
  }
});

avatarRoutes.put("/api/avatar/presets/:id", async (c) => {
  try {
    const id = c.req.param("id");
    const body = await c.req.json();
    const data: Record<string, unknown> = {};
    if (body.name !== undefined) data.name = body.name;
    if (body.description !== undefined) data.description = presetDescription(body.description);
    if (body.meshVisibility !== undefined) data.meshVisibility = body.meshVisibility;
    if (body.morphOverrides !== undefined) data.morphOverrides = body.morphOverrides;
    if (body.materialOverrides !== undefined) data.materialOverrides = body.materialOverrides;
    if (body.sortOrder !== undefined) data.sortOrder = Number(body.sortOrder);
    const preset = await prisma.avatarSettingsPreset.update({ where: { id }, data });
    return c.json(preset);
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2025") {
      return c.json({ error: "Preset not found" }, 404);
    }
    return c.json({ error: "Failed to update preset" }, 500);
  }
});

avatarRoutes.delete("/api/avatar/presets/:id", async (c) => {
  try {
    const id = c.req.param("id");
    await prisma.avatarSettingsPreset.delete({ where: { id } });
    return c.json({ deleted: true });
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2025") {
      return c.json({ error: "Preset not found" }, 404);
    }
    return c.json({ error: "Failed to delete preset" }, 500);
  }
});

// -- Animation Triggers --
avatarRoutes.get("/api/avatar/animation-triggers", async (c) => {
  const rows = await prisma.avatarAnimation.findMany({ orderBy: [{ sortOrder: "asc" }, { id: "asc" }] });
  return c.json(rows.map((r) => ({ id: r.id, name: r.name, description: r.description, enabled: r.enabled, sort_order: r.sortOrder })));
});

avatarRoutes.post("/api/avatar/animation-triggers", async (c) => {
  try {
    const body = await c.req.json();
    const { name, description, enabled, sort_order } = body ?? {};
    if (typeof name !== "string" || !name.trim()) return c.json({ error: "name is required" }, 400);
    const row = await prisma.avatarAnimation.create({
      data: { name: name.trim(), description: typeof description === "string" ? description : null, enabled: typeof enabled === "boolean" ? enabled : true, sortOrder: Number.isFinite(sort_order) ? Number(sort_order) : 0 },
    });
    return c.json({ id: row.id, name: row.name, description: row.description, enabled: row.enabled, sort_order: row.sortOrder }, 201);
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2002") {
      return c.json({ error: "An animation with that name already exists" }, 409);
    }
    return c.json({ error: "Failed to create animation" }, 500);
  }
});

avatarRoutes.put("/api/avatar/animation-triggers/:id", async (c) => {
  try {
    const id = parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) return c.json({ error: "invalid id" }, 400);
    const body = await c.req.json();
    const data: Record<string, unknown> = {};
    if (typeof body?.name === "string" && body.name.trim()) data.name = body.name.trim();
    if (body?.description === null || typeof body?.description === "string") data.description = body.description;
    if (typeof body?.enabled === "boolean") data.enabled = body.enabled;
    if (Number.isFinite(body?.sort_order)) data.sortOrder = Number(body.sort_order);
    if (Object.keys(data).length === 0) return c.json({ error: "no fields to update" }, 400);
    const row = await prisma.avatarAnimation.update({ where: { id }, data });
    return c.json({ id: row.id, name: row.name, description: row.description, enabled: row.enabled, sort_order: row.sortOrder });
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err) {
      const code = (err as { code: string }).code;
      if (code === "P2025") return c.json({ error: "Animation not found" }, 404);
      if (code === "P2002") return c.json({ error: "An animation with that name already exists" }, 409);
    }
    return c.json({ error: "Failed to update animation" }, 500);
  }
});

avatarRoutes.delete("/api/avatar/animation-triggers/:id", async (c) => {
  try {
    const id = parseInt(c.req.param("id"), 10);
    if (!Number.isFinite(id)) return c.json({ error: "invalid id" }, 400);
    await prisma.avatarAnimation.delete({ where: { id } });
    return c.json({ deleted: true });
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && (err as { code: string }).code === "P2025") {
      return c.json({ error: "Animation not found" }, 404);
    }
    return c.json({ error: "Failed to delete animation" }, 500);
  }
});

// -- Animations (filesystem scan) --
function stemToName(stem: string): string {
  return stem.replace(/[_-]/g, " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
}

avatarRoutes.get("/api/avatar/animations", (c) => {
  try {
    const animDir = path.join(avatarModelsDir(), "animations");
    if (!fs.existsSync(animDir)) return c.json([]);
    const entries = fs.readdirSync(animDir, { withFileTypes: true });
    const clips = entries
      .filter((e) => e.isFile() && path.extname(e.name).toLowerCase() === ".fbx")
      .map((e) => ({ name: stemToName(path.basename(e.name, path.extname(e.name))), path: `/models/animations/${e.name}` }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return c.json(clips);
  } catch (err) {
    console.error("GET /api/avatar/animations error:", err);
    return c.json([], 500);
  }
});

// -- Models (filesystem scan + Prisma name overrides) --
function modelPathToPhotoName(modelPath: string): string {
  const rel = modelPath.replace(/^\/models\//, "");
  const noExt = rel.replace(/\.[^/.]+$/, "");
  return noExt.replace(/\//g, "__");
}

avatarRoutes.get("/api/avatar/models", (c) => {
  try {
    const MODELS_DIR = avatarModelsDir();
    const PHOTOS_DIR = avatarPhotosDir();
    const SKIP_DIRS = new Set(["animations"]);

    let names: Record<string, string> = {};
    try { names = readAvatarNames(); } catch (err) { console.error("Couldn't read the avatar names; listing file names:", err); }

    const hasPhoto = (mp: string) => fs.existsSync(path.join(PHOTOS_DIR, `${modelPathToPhotoName(mp)}.jpg`));

    const models: { name: string; path: string; hasPhoto: boolean }[] = [];
    // A fresh install has no models yet: that is an empty list, not an error.
    if (!fs.existsSync(MODELS_DIR)) return c.json(models);
    const topEntries = fs.readdirSync(MODELS_DIR, { withFileTypes: true });

    for (const entry of topEntries) {
      if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if ([".vrm", ".glb", ".gltf"].includes(ext)) {
          const mp = `/models/${entry.name}`;
          models.push({ name: names[mp] ?? path.basename(entry.name, ext), path: mp, hasPhoto: hasPhoto(mp) });
        }
      }
    }
    for (const entry of topEntries) {
      if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) continue;
      const subEntries = fs.readdirSync(path.join(MODELS_DIR, entry.name), { withFileTypes: true });
      for (const sub of subEntries) {
        if (!sub.isFile()) continue;
        const ext = path.extname(sub.name).toLowerCase();
        if ([".vrm", ".fbx", ".glb", ".gltf"].includes(ext)) {
          const mp = `/models/${entry.name}/${sub.name}`;
          models.push({ name: names[mp] ?? `${path.basename(sub.name, ext)} (${ext.slice(1).toUpperCase()})`, path: mp, hasPhoto: hasPhoto(mp) });
        }
      }
    }
    models.sort((a, b) => a.name.localeCompare(b.name));
    return c.json(models);
  } catch (err) {
    console.error("GET /api/avatar/models error:", err);
    return c.json([], 500);
  }
});

avatarRoutes.patch("/api/avatar/models", async (c) => {
  const body = await c.req.json();
  const modelPath = typeof body.path === "string" ? body.path : null;
  const newName = typeof body.newName === "string" ? body.newName.trim() : null;
  if (!modelPath || !newName) return c.json({ error: "Missing path or newName" }, 400);
  // eslint-disable-next-line no-control-regex -- stripping them is the point
  const safeName = newName.replace(/[\x00-\x1f]/g, "").trim();
  if (!safeName) return c.json({ error: "Invalid name" }, 400);
  let names: Record<string, string>;
  try {
    names = readAvatarNames();
  } catch (err) {
    console.error("PATCH /api/avatar/models: couldn't read the avatar names:", err);
    return c.json({ error: "Couldn't read the saved avatar names, so nothing was renamed." }, 500);
  }
  names[modelPath] = safeName;
  writeAvatarNames(names);
  return c.json({ name: safeName, path: modelPath });
});

avatarRoutes.delete("/api/avatar/models", async (c) => {
  const body = await c.req.json();
  const modelPath = typeof body.path === "string" ? body.path : null;
  if (!modelPath) return c.json({ error: "Missing path" }, 400);

  const MODELS_DIR = avatarModelsDir();
  if (!modelPath.startsWith("/models/")) return c.json({ error: "Invalid path" }, 400);
  const relativePath = modelPath.replace(/^\/models\//, "");
  const filePath = path.resolve(MODELS_DIR, relativePath);
  const contained = path.relative(path.resolve(MODELS_DIR), filePath);
  if (!contained || contained.startsWith("..") || path.isAbsolute(contained)) return c.json({ error: "Invalid path" }, 400);
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return c.json({ error: "Model not found" }, 404);

  await unlink(filePath);
  const parentDir = path.dirname(filePath);
  if (parentDir !== MODELS_DIR) { try { await rmdir(parentDir); } catch { /* non-empty */ } }

  const photoPath = path.join(avatarPhotosDir(), `${modelPathToPhotoName(modelPath)}.jpg`);
  try { await unlink(photoPath); } catch { /* no photo */ }

  try {
    const names = readAvatarNames();
    if (names[modelPath]) { delete names[modelPath]; writeAvatarNames(names); }
  } catch (err) {
    console.error("Couldn't remove the deleted avatar's name:", err);
  }

  await prisma.$transaction([
    prisma.avatarSettings.deleteMany({ where: { modelPath } }),
    prisma.avatarSettingsPreset.deleteMany({ where: { modelPath } }),
    prisma.boneMapping.deleteMany({ where: { modelPath } }),
    prisma.avatarClipOverride.deleteMany({ where: { modelPath } }),
    prisma.avatarClipTuning.deleteMany({ where: { modelPath } }),
  ]);

  return c.json({ deleted: true, path: modelPath });
});

// -- Model Photos --
avatarRoutes.post("/api/avatar/model-photos", imageUploadLimit, async (c) => {
  const body = await c.req.json();
  const modelPath = typeof body.modelPath === "string" ? body.modelPath : null;
  const dataUrl = typeof body.dataUrl === "string" ? body.dataUrl : null;
  if (!modelPath || !dataUrl) return c.json({ error: "Missing modelPath or dataUrl" }, 400);
  const name = modelPathToPhotoName(modelPath);
  if (!name) return c.json({ error: "Invalid modelPath" }, 400);

  const base64 = dataUrl.replace(/^data:image\/\w+;base64,/, "");
  const buffer = Buffer.from(base64, "base64");
  const PHOTOS_DIR = avatarPhotosDir();
  if (!existsSync(PHOTOS_DIR)) await mkdir(PHOTOS_DIR, { recursive: true });
  await writeFile(path.join(PHOTOS_DIR, `${name}.jpg`), buffer);
  return c.json({ photoUrl: `/model-photos/${name}.jpg` });
});
