import { useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";

import { AddModelDialog } from "@/app/models/AddModelDialog";
import ProviderAccountsPanel from "@/app/providers/ProviderConnections";
import { isInferenceAccount } from "@/app/providers/useProviders";

import { TENANT_AGENT_BACKEND } from "./api";

/**
 * Presets run on models already in the library, and a fresh tenant's library
 * is empty by design: connecting a provider adds no models. When nothing can
 * run an agent yet, offer the same Add model step as the custom bot, opened
 * once, then let the caller replan the lineup (TASK-2602).
 */
export function PresetModelPrompt({ accessKey, onAdded, open, onOpenChange }: {
  accessKey: string;
  onAdded: () => void;
  /** Controlled by the page so a bot row's "Add a chat model" can open it too. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const setOpen = onOpenChange;
  return (
    <div className="space-y-3 rounded-xl border border-cyan-300/20 bg-cyan-400/[0.06] p-4">
      <p className="text-body leading-6 text-white/75">
        Your bots don’t have a chat model yet. Choose one and the selected bots will use it. If you haven’t connected an AI service yet, you can do that here too.
      </p>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-cyan-400/90 px-4 text-body font-semibold text-slate-950 hover:bg-cyan-300 focus-visible:outline-2 focus-visible:outline-cyan-300"
      >
        <Plus className="h-4 w-4" /> Choose a model
      </button>
      <AddModelDialog
        open={open}
        onClose={() => setOpen(false)}
        suggestedAgentBackend={TENANT_AGENT_BACKEND}
        suggestedAccessKey={accessKey || undefined}
        requireUsableRoute
        connectionSetup={<ProviderAccountsPanel include={isInferenceAccount} />}
        targetLabel="your bots"
        onAdded={async () => {
          await queryClient.invalidateQueries({ queryKey: ["model-catalog"] });
          onAdded();
        }}
      />
    </div>
  );
}
