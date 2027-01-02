"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";

import SectionHeader from "../_components/SectionHeader";
import HealthSection from "./health/HealthSection";
import NightlyBackup from "./health/NightlyBackup";
import MaintenanceSection from "./MaintenanceSection";
import { requestJson } from "@/lib/apiClient";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { useIsAdmin } from "@/lib/useIsAdmin";

/* ── Types (mirroring llm-bawt SystemStatus) ────────────────────── */

interface BotSummary {
  slug: string;
  name?: string;
  is_default?: boolean;
}

interface SystemStatus {
  config?: {
    version?: string;
    mode?: string;
    environment?: string;
    bot_name?: string;
    bot_slug?: string;
    model_alias?: string | null;
    model_source?: string | null;
    all_bots?: BotSummary[];
    models_defined?: number;
    models_service?: number | null;
    scheduler_enabled?: boolean;
    scheduler_interval?: number;
    [k: string]: unknown;
  };
  service?: {
    available?: boolean;
    healthy?: boolean;
    uptime_seconds?: number | null;
    current_model?: string | null;
    default_model?: string | null;
    default_bot?: string | null;
    tasks_processed?: number;
    tasks_pending?: number;
  };
  mcp?: {
    mode?: string;
    status?: string;
    url?: string | null;
    http_status?: number | null;
  };
  model?: {
    alias?: string;
    type?: string;
    max_tokens?: number;
    context_window?: number | null;
    gpu_name?: string | null;
    vram_total_gb?: number | null;
    vram_free_gb?: number | null;
  } | null;
  memory?: {
    postgres_connected?: boolean;
    postgres_host?: string | null;
    postgres_error?: string | null;
    messages_count?: number;
    embeddings_available?: boolean;
  };
  dependencies?: {
    cuda_version?: string | null;
    llama_cpp_available?: boolean;
    llama_cpp_gpu?: boolean | null;
    hf_hub_available?: boolean;
    torch_available?: boolean;
    openai_key_set?: boolean;
    embeddings_available?: boolean;
    search_provider?: string | null;
  };
  [k: string]: unknown;
}

/* ── llm-bawt facts (TASK-3140: shown inside the opened llm-bawt app row) ── */

export function llmFacts(status: SystemStatus | undefined): string[] {
  if (!status) return [];
  const facts: string[] = [];
  const model = status.model?.alias ?? status.service?.current_model ?? status.config?.model_alias;
  if (model) facts.push(`default model ${model}`);
  const bots = status.config?.all_bots?.length;
  if (bots) facts.push(`${bots} bots`);
  const messages = status.memory?.messages_count;
  if (typeof messages === "number") facts.push(`${messages.toLocaleString()} messages stored`);
  if (status.memory) facts.push(status.memory.embeddings_available ? "embeddings on" : "embeddings off");
  if (status.mcp?.status) facts.push(`tools server ${status.mcp.status}`);
  return facts;
}

/* ── Page ───────────────────────────────────────────────────────── */

export default function SystemSettingsPage() {
  const isAdmin = useIsAdmin();
  const queryClient = useQueryClient();
  const statusQuery = useQuery<SystemStatus>({
    queryKey: ["settings-system", "status"],
    queryFn: () => requestJson<SystemStatus>("/api/chat/proxy/v1/status"),
    staleTime: 15_000,
  });
  // No timer (TASK-1184): service status moves with a restart (app:resync)
  // or a health verdict change; maintenance actions invalidate it themselves.
  useLiveRefresh(() => { void queryClient.invalidateQueries({ queryKey: ["settings-system", "status"] }); }, {
    windowEvents: ["app:health-changed", "app:services-changed" /* TASK-3210: a container replaced without a verdict change */],
  });
  const facts = llmFacts(statusQuery.data);

  return (
    <div className="@container">
      <div className="mx-auto w-full max-w-3xl @[68rem]:max-w-[88rem]">
        <SectionHeader title="System" description={`What's running, what the bots sign in to, and what's watched outside the app.${isAdmin ? "" : " Only an admin can change what's watched or run maintenance."}`} />
      </div>
      <HealthSection
        llmExtra={
          <p className="text-caption text-white/55">
            {facts.join(" · ")}{facts.length ? " · " : ""}
            <a href="/api/chat/proxy/v1/status" target="_blank" rel="noreferrer" className="text-cyan-300 underline-offset-2 hover:underline">raw status</a>
          </p>
        }
        readOnly={!isAdmin}
        maintenance={isAdmin ? <><NightlyBackup /><MaintenanceSection /></> : null}
      />
      <p className="mx-auto mt-6 w-full max-w-3xl text-caption text-white/55 @[68rem]:max-w-[88rem]">
        BawtHub is licensed for personal, non-commercial use (
        <a
          href="https://polyformproject.org/licenses/noncommercial/1.0.0"
          target="_blank"
          rel="noreferrer"
          className="underline decoration-white/30 underline-offset-2 hover:text-white/80"
        >
          PolyForm Noncommercial 1.0.0
        </a>
        ).
      </p>
    </div>
  );
}
