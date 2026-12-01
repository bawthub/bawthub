"use client";

import dynamic from "@/lib/lazyImport";
import PageHeader from "@/app/(app)/(dashboard)/tools/_components/PageHeader";
import ToolsPageShell from "@/app/(app)/(dashboard)/tools/_components/ToolsPageShell";
import { useAvatarViewControls } from "../avatarViews";

// Dynamic import — keeps three.js / R3F / drei out of the main bundle.
const BoneMappingAdmin = dynamic(() => import("@/app/BoneMappingAdmin"), {
  ssr: false,
  loading: () => (
    <div className="flex items-center justify-center py-24 text-white/40 text-body">
      Loading 3D viewer…
    </div>
  ),
});

export default function BoneMappingPage() {
  useAvatarViewControls("/avatar/bones");
  return (
    <ToolsPageShell
      header={
        <PageHeader
          title="Avatar — Bone Mapping"
          description="Inspect and configure bone-to-animation mappings. VRM models show their built-in humanoid mapping; non-VRM models can be manually mapped for consistent animation retargeting."
        />
      }
    >
      <BoneMappingAdmin />
    </ToolsPageShell>
  );
}
