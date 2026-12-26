"use client";

import { PersonStanding } from "lucide-react";
import AnimationTriggersAdmin from "@/app/AnimationTriggersAdmin";
import PageHeader from "@/app/(app)/(dashboard)/tools/_components/PageHeader";
import ToolsPageShell from "@/app/(app)/(dashboard)/tools/_components/ToolsPageShell";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";

export default function AvatarAnimationsPage() {
  useToolsPageControls("/avatar/animations", { actions: [{ label: "Viewer", Icon: PersonStanding, href: "/avatar" }] });
  return (
    <ToolsPageShell
      header={
        <PageHeader
          title="Avatar — Animations"
          description="The animations the system can pick from to go with a voice reply, and when to use each."
        />
      }
    >
      <div className="max-w-2xl">
        <AnimationTriggersAdmin />
      </div>
    </ToolsPageShell>
  );
}
