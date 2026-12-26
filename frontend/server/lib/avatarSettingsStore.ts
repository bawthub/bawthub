/** TASK-3983: the one writer of a model's saved avatar settings and bone mapping. */
import type { AvatarSettings, BoneMapping } from "@prisma/client";
import { Prisma } from "@prisma/client";
import { applySettingsChange, type AvatarSettingsChange } from "@/lib/avatarSettings";
import { applyBoneMappingChange, type BoneMappingChange } from "@/lib/boneMappingChange";
import { prisma } from "./prisma";

type Db = Pick<typeof prisma, "$transaction">;

/** Applies a change to the settings as they are now; two saves at once queue up. */
export async function saveAvatarSettings(
  modelPath: string, change: AvatarSettingsChange, db: Db = prisma,
): Promise<AvatarSettings> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`avatar-settings:${modelPath}`}))`;
    const row = await tx.avatarSettings.findUnique({ where: { modelPath } });
    const data = applySettingsChange(row, change) as Prisma.AvatarSettingsUpdateInput;
    return tx.avatarSettings.upsert({
      where: { modelPath },
      create: { meshVisibility: {}, morphOverrides: {}, ...(data as Partial<Prisma.AvatarSettingsCreateInput>), modelPath },
      update: data,
    });
  });
}

/** The same for the model's bones and lip-sync shapes. */
export async function saveBoneMapping(modelPath: string, change: BoneMappingChange, db: Db = prisma): Promise<BoneMapping> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`bone-mapping:${modelPath}`}))`;
    const row = await tx.boneMapping.findUnique({ where: { modelPath } });
    const { mapping, morphTargets } = applyBoneMappingChange(row, change);
    const data = {
      rigType: change.rigType, allBoneNames: change.allBoneNames ?? Prisma.DbNull,
      mapping, morphTargets: morphTargets as Prisma.InputJsonObject,
    };
    return tx.boneMapping.upsert({ where: { modelPath }, create: { modelPath, ...data }, update: data });
  });
}
