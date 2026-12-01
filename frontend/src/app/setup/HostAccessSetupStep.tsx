import { useQuery } from "@tanstack/react-query";
import { CheckCircle2 } from "lucide-react";
import HostAccessPage from "@/app/(app)/(dashboard)/tools/settings/host-access/page";
import { isConnected } from "@/app/(app)/(dashboard)/tools/settings/host-access/hostAccessState";
import { api } from "@/app/(app)/(dashboard)/tools/approvals/_lib/types";
import AppEventStream from "@/app/AppEventStream";

type HostRow = { id: number; label: string; status: string; known_host_keys: string[] };

/**
 * Optional setup step (TASK-2520): let the bots reach this computer over SSH.
 *
 * Reuses the Settings > Host access flow unchanged; every action there still
 * asks for approval. Skip only advances: it enables, grants and probes
 * nothing. "Connected" shows only for a host with a pinned key and a passing
 * login. Separate from signing in to the app in a browser.
 */
export default function HostAccessSetupStep({ onDone, onSkip }: { onDone: () => void; onSkip: () => void }) {
  // Same query key as the page, so both read one cache entry.
  const query = useQuery({
    queryKey: ["host-access"],
    queryFn: () => api<{ hosts: HostRow[] }>("/ops/host-access"),
  });
  const connected = (query.data?.hosts ?? []).filter(isConnected);

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3 text-caption text-white/60">
        <p className="text-body text-white/80">Optional: host access</p>
        <p className="mt-1">
          Lets the bots run commands on this computer (or another one) over SSH with this installation&apos;s own key.
          This is not signing in to the app in your browser. Nothing is turned on unless you go through the steps
          below, and you can set it up or revoke it later in Settings &gt; Host access.
        </p>
      </div>

      {/* /setup sits outside AppLayoutClient, so it has no app stream of its
          own. Mount the one stream here so ops_job completion reaches the
          embedded page's useLiveRefresh (no polling). */}
      <AppEventStream />
      <HostAccessPage />

      {connected.length > 0 && (
        <p className="flex items-center gap-2 text-caption text-emerald-300">
          <CheckCircle2 className="h-4 w-4" /> Connected: {connected.map((h) => h.label).join(", ")}
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onSkip} className="inline-flex min-h-[44px] items-center rounded-lg border border-white/10 px-4 text-body text-white/80">
          Skip for now
        </button>
        <button type="button" onClick={onDone} disabled={connected.length === 0} className="inline-flex min-h-[44px] items-center rounded-lg bg-violet-500/80 px-4 text-body text-white disabled:opacity-50">
          Continue
        </button>
      </div>
    </div>
  );
}
