import { checkPickedAvatar } from "@/lib/avatarFileCheck";
import { requestJson } from "@/lib/apiClient";
import { useAvatarStore } from "../useAvatarStore";

export async function storeFile(file: File, signal: AbortSignal) {
  if (!/\.(vrm|glb)$/i.test(file.name)) throw new Error("Choose a .vrm or .glb file.");
  await checkPickedAvatar(file, file.name);
  signal.throwIfAborted();
  const { model } = await requestJson<{ model: { name: string; path: string } }>(
    `/api/avatar/models?filename=${encodeURIComponent(file.name)}`,
    { method: "POST", signal, body: file, headers: { "Content-Type": "application/octet-stream" } },
    "Couldn’t add the file. Try again.",
  );
  useAvatarStore.setState(({ availableModels }) => availableModels.some(m => m.path === model.path)
    ? {} : { availableModels: [...availableModels, { ...model, hasPhoto: false }] });
  return model.path;
}
