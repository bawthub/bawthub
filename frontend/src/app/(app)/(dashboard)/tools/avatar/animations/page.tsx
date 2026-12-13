"use client";

import AnimationTriggersAdmin from "@/app/AnimationTriggersAdmin";
import PageHeader from "@/app/(app)/(dashboard)/tools/_components/PageHeader";
import ToolsPageShell from "@/app/(app)/(dashboard)/tools/_components/ToolsPageShell";
import { useAvatarViewControls } from "../avatarViews";
import { LiveAvatarSettings } from "../LiveAvatarSettings";

export default function AvatarAnimationsPage() {
  useAvatarViewControls("/avatar/animations");
  return (
    <ToolsPageShell
      header={
        <PageHeader
          title="Avatar — Animations"
          description="Manage the catalog of animation clips the system can pick from to accompany a voice response. Names must match the FBX clip names in public/models/animations/."
        />
      }
    >
      <div className="@container max-w-2xl space-y-6">
        <LiveAvatarSettings />
        <AnimationTriggersAdmin />
      </div>
    </ToolsPageShell>
  );
}
