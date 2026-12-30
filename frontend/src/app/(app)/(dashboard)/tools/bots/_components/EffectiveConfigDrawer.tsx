"use client";

import { useQuery } from "@tanstack/react-query";
import { X, Layers } from "lucide-react";
import { toolsApi } from "@/app/tools/api";
import { PopupShell } from "@/lib/ui/PopupShell";
import { Notice } from "@/lib/ui/Notice";
import { ADMIN_ONLY_SETTINGS, useAdminCheck } from "@/lib/useIsAdmin";

/**
 * Effective-config inspector drawer (TASK-487/507).
 *
 * "What is this bot actually running?" in one click. Reads the read-only
 * /v1/config/effective endpoint — the SAME assembly a live turn uses — and
 * surfaces resolved prompt sections, settings, and typed flags with per-source
 * provenance badges. Flags the backend does NOT consume on this bot_type are
 * called out explicitly (the exact "summaries on but ignored" confusion this
 * whole project exists to kill).
 */

const SOURCE_STYLES: Record<string, string> = {
  // code/registry defaults — lowest precedence, muted
  default: "border-white/15 bg-white/5 text-white/50",
  code_default: "border-white/15 bg-white/5 text-white/50",
  // global scope — sky
  global: "border-sky-400/30 bg-sky-500/10 text-sky-200/80",
  global_override: "border-sky-400/30 bg-sky-500/10 text-sky-200/80",
  // bot scope — emerald (highest precedence, the bot's own value)
  bot: "border-emerald-400/30 bg-emerald-500/10 text-emerald-200/80",
  bot_override: "border-emerald-400/30 bg-emerald-500/10 text-emerald-200/80",
  // per-turn request flag — amber
  request_flag: "border-amber-400/30 bg-amber-500/10 text-amber-200/80",
};

function SourceBadge({ source }: { source: string }) {
  const cls = SOURCE_STYLES[source] ?? "border-white/15 bg-white/5 text-white/50";
  return (
    <span className={`rounded border px-1 py-px text-caption font-medium uppercase tracking-wide ${cls}`}>
      {source}
    </span>
  );
}

function renderValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

interface Props {
  slug: string;
  open: boolean;
  onClose: () => void;
}

export default function EffectiveConfigDrawer({ slug, open, onClose }: Props) {
  const { isAdmin, checked } = useAdminCheck();
  const { data: fetchedData, isFetching: loading, error } = useQuery({
    queryKey: ["effective-config", slug, open],
    queryFn: () => toolsApi.getEffectiveConfig(slug),
    enabled: checked && isAdmin && open && Boolean(slug),
    staleTime: 0,
  });
  const data = loading || !isAdmin ? null : fetchedData;

  if (!open) return null;

  return (
    <PopupShell label="Effective configuration" onClose={onClose} presentation="drawer"
      overlayClassName="bg-slate-950/70 backdrop-blur-sm" panelClassName="max-w-lg !bg-slate-950/95">
        <header className="flex items-center justify-between gap-2 border-b border-white/10 px-4 py-3">
          <div className="flex items-center gap-2">
            <Layers className="h-4 w-4 text-cyan-300" />
            <div>
              <p className="text-caption font-medium text-white/85">Effective config</p>
              <p className="text-caption text-white/40">{slug}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md border border-white/10 bg-white/5 p-1 text-white/55 hover:bg-white/10"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
          {loading && <p className="text-caption text-white/45">Resolving…</p>}
          {!isAdmin && <p className="text-body text-white/70">{ADMIN_ONLY_SETTINGS}</p>}
          {isAdmin && error && (
            <Notice tone="error" size="sm">Inspection failed: {error.message}</Notice>
          )}

          {data && (
            <>
              {/* Identity */}
              <section className="grid grid-cols-2 gap-2">
                <Meta label="bot_type" value={data.bot_type} />
                <Meta label="model" value={data.model_alias} />
                <Meta label="model_type" value={data.model_type} />
                <Meta label="prompt chars" value={String(data.prompt.total_chars)} />
              </section>

              {/* Prompt sections */}
              <Group title={`Prompt sections (${data.prompt.section_count})`}>
                <div className="space-y-1">
                  {data.prompt.sections.map((s) => (
                    <div
                      key={`${s.name}-${s.position}`}
                      className="flex items-center justify-between gap-2 rounded-md border border-white/8 bg-white/[0.03] px-2 py-1"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-caption text-white/75">{s.name}</p>
                        <p className="text-caption text-white/35">
                          #{s.position} · {s.char_len} ch · gate: {s.gate}
                        </p>
                      </div>
                      <SourceBadge source={s.source} />
                    </div>
                  ))}
                </div>
              </Group>

              {/* Resolved scalar settings */}
              <Group title="Settings">
                <div className="space-y-1">
                  {data.settings.map((s) => (
                    <div
                      key={s.key}
                      className="flex items-center justify-between gap-2 rounded-md border border-white/8 bg-white/[0.03] px-2 py-1"
                    >
                      <span className="font-mono text-caption text-white/65">{s.key}</span>
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-caption text-white/80">{renderValue(s.value)}</span>
                        <SourceBadge source={s.source} />
                      </div>
                    </div>
                  ))}
                </div>
              </Group>

              {/* Typed flags — with NOT-consumed callouts */}
              <Group title="Typed flags">
                <div className="space-y-1">
                  {data.flags.map((f) => (
                    <div
                      key={f.key}
                      className={`rounded-md border px-2 py-1 ${
                        f.consumed
                          ? "border-white/8 bg-white/[0.03]"
                          : "border-amber-400/25 bg-amber-500/[0.06]"
                      }`}
                      title={f.note}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-caption text-white/70">{f.key}</span>
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-caption text-white/80">{renderValue(f.value)}</span>
                          <SourceBadge source={f.source} />
                        </div>
                      </div>
                      <p className="mt-0.5 text-caption text-white/35">
                        applies_to: {f.applies_to.join(", ") || "—"}
                        {!f.consumed && (
                          <span className="ml-1 font-medium text-amber-300/80">· NOT CONSUMED here</span>
                        )}
                      </p>
                    </div>
                  ))}
                </div>
              </Group>

              {/* Downstream augmentation (bridge-appended) */}
              {data.downstream_augmentation.length > 0 && (
                <Group title="Downstream augmentation">
                  <div className="space-y-1">
                    {data.downstream_augmentation.map((d) => (
                      <div key={d.name} className="rounded-md border border-white/8 bg-white/[0.03] px-2 py-1">
                        <p className="text-caption text-white/70">{d.name}</p>
                        <p className="text-caption text-white/35">{d.appended_by}</p>
                      </div>
                    ))}
                  </div>
                </Group>
              )}
            </>
          )}
        </div>
    </PopupShell>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-white/8 bg-white/[0.03] px-2 py-1">
      <p className="text-caption uppercase tracking-wide text-white/35">{label}</p>
      <p className="truncate font-mono text-caption text-white/80">{value}</p>
    </div>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section>
      <p className="mb-1.5 text-caption uppercase tracking-[0.14em] text-white/35">{title}</p>
      {children}
    </section>
  );
}
