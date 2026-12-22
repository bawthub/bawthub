import type { ReactNode } from "react";
import { useVoiceCapability, VoiceOffNote } from "@/app/VoiceCapability";
import ToolsPageShell from "../_components/ToolsPageShell";

/** Mounts a voice page only once this install is known to have voice (or the check failed). */
export default function VoicePageGate({ title, children }: { title: string; children: ReactNode }) {
  const capability = useVoiceCapability();
  if (capability === "checking") {
    return <div className="rounded-xl border border-white/10 bg-black/25 p-6 text-body text-white/70">Loading…</div>;
  }
  if (capability === "off") {
    return (
      <ToolsPageShell header={<h1 className="text-title font-semibold text-white">{title}</h1>}>
        <VoiceOffNote className="rounded-xl border border-white/10 bg-black/25 p-5" />
      </ToolsPageShell>
    );
  }
  return children;
}
