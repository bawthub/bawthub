"use client";

import { PersonStanding } from "lucide-react";
import { useToolsPageControls, type ToolsAction } from "@/app/tools/toolsPageControls";
import { useRouter } from "@/lib/routing";

/**
 * Avatar's admin pages are views of one Chat › Avatar tab (TASK-2168): the
 * header row shows Animations and Bone mapping as view tabs, and Viewer opens
 * the fullscreen avatar. Each view keeps its own URL.
 */
export const AVATAR_VIEWS = [
  { value: "/avatar/animations", label: "Animations" },
  { value: "/avatar/bones", label: "Bone mapping" },
] as const;

export type AvatarViewPath = (typeof AVATAR_VIEWS)[number]["value"];

export function useAvatarViewControls(path: AvatarViewPath, actions: ToolsAction[] = []) {
  const router = useRouter();
  useToolsPageControls(path, {
    choices: [{
      label: "Avatar views", view: true, value: path,
      options: AVATAR_VIEWS.map((view) => ({ ...view })),
      onChange: (next) => { if (next !== path) router.push(next); },
    }],
    actions: [{ label: "Viewer", Icon: PersonStanding, href: "/avatar" }, ...actions],
  });
}
