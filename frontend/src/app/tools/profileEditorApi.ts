import { useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/apiClient";
import { toolsApi, type ProfileDetail } from "@/app/tools/api";
import { useChatStore } from "@/app/chat/useChatStore";
import { viewerAuthorQueryKey } from "@/app/chat/useViewerAuthor";
import { emitAppEvent } from "@/lib/appEvents";

export type ProfileEntityType = "user" | "bot";
export type ProfileTarget = { type: ProfileEntityType; id: string };
export type ProfileFields = Pick<ProfileDetail, "display_name" | "description" | "avatar" | "color" | "email" | "summary">;
export const profileEditorKey = ({ type, id }: ProfileTarget) => ["profile-editor", type, id] as const;
export const userProfilesKey = ["profile-editor-users"] as const;

export function useSaveProfileFields(target: ProfileTarget) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (fields: ProfileFields) => saveProfileFields(target, fields, client),
    onSuccess: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: profileEditorKey(target), exact: true }),
        ...(target.type === "user" ? [client.invalidateQueries({ queryKey: userProfilesKey })] : []),
      ]);
    },
  });
}

/** A managed bot's presentation is read by the bot registry; summaries and
 * attributes are in the typed profile. Never let a stale typed-profile mirror
 * (or a truthy fallback) override a managed bot's saved blank/cleared field. */
export async function readProfile({ type, id }: ProfileTarget): Promise<ProfileDetail> {
  if (type === "user") return toolsApi.getProfileByEntity(type, id);
  const [bot, context] = await Promise.all([
    toolsApi.getBotProfile(id),
    toolsApi.getProfileByEntity(type, id).catch((error: unknown) => {
      if (error instanceof ApiError && error.status === 404) return null;
      throw error;
    }),
  ]);
  return {
    ...context,
    entity_type: "bot",
    entity_id: bot.slug,
    display_name: bot.name,
    description: bot.description,
    avatar: bot.avatar,
    avatar_render: bot.avatar_render,
    color: bot.color,
    renaming_to: bot.renaming_to,
  };
}

/** One shared field mutation for the editor and Chat's color shortcut. Callers
 * send only edited fields. A save addresses one backing record: never dual-write
 * a presentation mirror or accidentally include a bot's runtime settings. */
export async function saveProfileFields({ type, id }: ProfileTarget, fields: ProfileFields, client: QueryClient): Promise<void> {
  if (type === "bot" && fields.summary === undefined) {
    const { display_name, description, avatar, color, email } = fields;
    if (email !== undefined) throw new Error("Bots do not have a profile email.");
    if (display_name !== undefined && !display_name?.trim()) throw new Error("Enter a bot name before saving.");
    const saved = await toolsApi.patchBotProfile(id, {
      ...(display_name === undefined ? {} : { name: display_name!.trim() }),
      ...(description === undefined ? {} : { description: description?.trim() ?? "" }),
      ...(avatar === undefined ? {} : { avatar: avatar?.trim() || null }),
      ...(color === undefined ? {} : { color }),
    });
    useChatStore.getState().patchAuthorPresentation(type, id, {
      displayName: saved.name, color: saved.color || "slate",
      avatar: saved.avatar ?? null, avatarRender: saved.avatar_render ?? null,
    });
    emitAppEvent("app:bots-updated");
    return;
  }
  if (type === "bot" && Object.keys(fields).some((key) => key !== "summary")) {
    throw new Error("Save the bot summary separately from its presentation.");
  }
  const saved = await toolsApi.updateProfile(type, id, Object.fromEntries(
    Object.entries(fields).map(([key, value]) => [key, value ?? ""]),
  ));
  if (type === "user") {
    if (fields.color !== undefined) {
      // An in-flight viewer lookup may still have the color from before this save.
      const queryKey = viewerAuthorQueryKey(id);
      await client.cancelQueries({ queryKey, exact: true });
      client.setQueryData(queryKey, saved);
    }
    useChatStore.getState().patchAuthorPresentation(type, id, {
      displayName: saved.display_name || id, color: saved.color || "slate",
      avatar: saved.avatar ?? null, avatarRender: saved.avatar_render ?? null,
    });
  }
}
