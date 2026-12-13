"use client";

import clsx from "clsx";
import { Plus, Search, X } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import type { ModelEndpoint } from "@/app/tools/api-types";
import type { ModelRecord } from "@/lib/useModels";

import { EndpointPickerList } from "./EndpointPickerList";
import {
  backendLabel,
  compatibleModels,
  groupModels,
} from "./modelGrouping";
import { PROVIDER_META, ProviderIcon } from "./modelProviders";
import { EligibilityDot, PickerRow } from "./pickerParts";
import { PopupShell } from "./PopupShell";

/** Custom thin scrollbar (webkit + firefox) so the list never shows the fat
 *  default bar that looked chopped in the anchored dropdown. */
const SCROLLBAR =
  "[scrollbar-width:thin] [scrollbar-color:rgba(255,255,255,0.18)_transparent] " +
  "[&::-webkit-scrollbar]:w-1.5 [&::-webkit-scrollbar-track]:bg-transparent " +
  "[&::-webkit-scrollbar-thumb]:rounded-full [&::-webkit-scrollbar-thumb]:bg-white/15 " +
  "hover:[&::-webkit-scrollbar-thumb]:bg-white/25";

interface PickerCommonProps {
  open: boolean;
  onClose: () => void;
  /** Offer a "None" row that clears the selection (bot editor wants it). */
  includeNone?: boolean;
  /** Optional context line pinned to the footer (e.g. the chat "next message" hint). */
  footerNote?: ReactNode;
  /** When set, show a "+ Add model" action in the footer that invokes this
   *  (the caller opens its own AddModelDialog). The picker closes first. */
  onAddModel?: () => void;
}

/** Pick a catalog alias (schedules, routing, job models, subagent model). */
export interface AliasPickerProps extends PickerCommonProps {
  mode?: "alias";
  value: string;
  onChange: (id: string) => void;
  models: ModelRecord[] | undefined;
  agentBackend?: string | null;
  /** An automatic router, rather than one bot, validates backend compatibility. */
  allBackends?: boolean;
}

/** Pick a bot's endpoint: a model on a specific route (API key, subscription…). */
export interface EndpointPickerProps extends PickerCommonProps {
  mode: "endpoint";
  value: number | null;
  /** `null` = the "None" row. */
  onChange: (endpoint: ModelEndpoint | null) => void;
  endpoints: ModelEndpoint[] | undefined;
  loading?: boolean;
  error?: string | null;
  /** Header line naming the runtime the list is for. */
  subtitle?: string;
  /** Label for a saved endpoint that is not in this list. */
  currentLabel?: string | null;
}

export type ModelPickerModalProps = AliasPickerProps | EndpointPickerProps;

/**
 * Full-surface model picker: a bottom-sheet on phones, a centered glass dialog
 * on ≥sm. Alias mode groups the backend-compatible catalog by provider;
 * endpoint mode groups a runtime's endpoints by route with the server's
 * eligibility. Both filter on a search box and keep the current selection
 * reachable. Rendered in a portal at the document root, above the composer
 * popover — and it stops its own pointer events from bubbling so the popover's
 * outside-click dismissal doesn't tear it down.
 */
export function ModelPickerModal(props: ModelPickerModalProps) {
  const { open, onClose, includeNone = false, footerNote, onAddModel } = props;
  const [query, setQuery] = useState("");
  const [previousOpen, setPreviousOpen] = useState(open);
  if (previousOpen !== open) {
    setPreviousOpen(open);
    if (open) setQuery("");
  }
  if (!open) return null;

  const noneSelected = props.mode === "endpoint" ? props.value === null : props.value === "";
  const pickNone = () => {
    if (props.mode === "endpoint") props.onChange(null);
    else props.onChange("");
    onClose();
  };
  const subtitle = props.mode === "endpoint"
    ? props.subtitle ?? ""
    : props.allBackends
      ? "All execution backends · routing checks compatibility"
      : backendLabel(props.agentBackend);

  return (
    <PopupShell label="Select model" presentation="sheet" zClassName="z-[9996]" onClose={onClose} stopPointerDown
      overlayClassName="bg-slate-950 sm:bg-slate-950/80" panelClassName="floating-glass-surface">
        {/* Header (sticky visual via flex-none) */}
        {/* sm+: a ~720 px dialog (the sheet panel sizes to its content). */}
        <div className="flex-none border-b border-white/10 bg-white/[0.02] sm:w-[min(45rem,calc(100vw-2rem))]">
          <div className="mx-auto mt-2 h-1 w-9 rounded-full bg-white/20 sm:hidden" />
          <div className="flex items-start justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <h2 className="text-body font-semibold text-white/90">Select model</h2>
              {subtitle ? <p className="truncate text-caption text-white/40">{subtitle}</p> : null}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="-mr-1 -mt-0.5 grid h-11 w-11 place-items-center rounded-lg text-white/50 transition-colors hover:bg-white/10 hover:text-white/90"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {/* Search */}
          <div className="px-4 pb-3">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/30" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search models…"
                aria-label="Search models"
                className="w-full rounded-xl border border-white/10 bg-white/[0.04] py-2 pl-8 pr-3 text-body text-white/90 placeholder:text-white/30 focus:border-cyan-300/40 focus:outline-none focus:ring-2 focus:ring-cyan-400/15"
              />
            </div>
          </div>
        </div>

        {/* List */}
        <div className={clsx("flex-1 overflow-y-auto overscroll-contain p-2", SCROLLBAR)}>
          {includeNone && !query && (
            <div className="mb-1">
              <PickerRow title={<span className="text-white/60">None</span>} selected={noneSelected} onClick={pickNone} />
            </div>
          )}

          {props.mode === "endpoint" ? (
            <EndpointPickerList
              endpoints={props.endpoints}
              value={props.value}
              query={query}
              currentLabel={props.currentLabel}
              loading={props.loading}
              error={props.error}
              onPick={(endpoint) => {
                if (endpoint.id !== props.value) props.onChange(endpoint);
                onClose();
              }}
            />
          ) : (
            <AliasPickerList {...props} query={query} />
          )}
        </div>

        {(onAddModel || footerNote) && (
          <div className="flex-none border-t border-white/10 bg-white/[0.02] px-4 py-2.5">
            {onAddModel && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onAddModel();
                }}
                className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-caption font-medium text-cyan-300/85 transition-colors hover:bg-white/[0.06] hover:text-cyan-200"
              >
                <Plus className="h-3.5 w-3.5" />
                Add model
              </button>
            )}
            {footerNote && (
              <div
                className={clsx(
                  "text-caption leading-snug text-white/40",
                  onAddModel && "mt-1.5 border-t border-white/10 pt-2",
                )}
              >
                {footerNote}
              </div>
            )}
          </div>
        )}
    </PopupShell>
  );
}

/**
 * Alias mode body. Aliases whose route the server refuses show its reason and
 * can't be newly picked; the current value stays pickable.
 */
function AliasPickerList({
  value,
  onChange,
  onClose,
  models,
  agentBackend,
  allBackends = false,
  query,
}: AliasPickerProps & { query: string }) {
  const compatible = useMemo(
    () => compatibleModels(models, agentBackend, allBackends),
    [models, agentBackend, allBackends],
  );

  // Current selection that's no longer compatible — surface it up top.
  const orphan = value && !compatible.some((m) => m.id === value) ? value : null;

  const groups = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? compatible.filter(
          (m) =>
            m.id.toLowerCase().includes(q) ||
            (m.model_id ?? "").toLowerCase().includes(q) ||
            (m.description ?? "").toLowerCase().includes(q),
        )
      : compatible;
    return groupModels(filtered, agentBackend);
  }, [compatible, query, agentBackend]);

  const totalShown = groups.reduce((n, g) => n + g.models.length, 0);

  const pick = (id: string) => {
    onChange(id);
    onClose();
  };

  const row = (model: Pick<ModelRecord, "id" | "model_id" | "eligibility">) => {
    const selected = model.id === value;
    const upstream = model.model_id && model.model_id !== model.id ? model.model_id : null;
    const refused = model.eligibility?.eligible === false;
    return (
      <PickerRow
        key={model.id}
        title={model.id}
        detail={refused
          ? <span className="text-rose-200/70">{model.eligibility?.reason}</span>
          : upstream ? <span className="font-mono">{upstream}</span> : null}
        selected={selected}
        disabled={refused && !selected}
        trailing={model.eligibility && model.eligibility.state !== "ok" ? <EligibilityDot eligibility={model.eligibility} /> : null}
        onClick={() => pick(model.id)}
      />
    );
  };

  return (
    <>
      {orphan && (!query || orphan.toLowerCase().includes(query.trim().toLowerCase())) && (
        <section className="mb-1.5">
          <div className="flex items-center gap-1.5 px-2 py-1.5 text-caption font-medium uppercase tracking-wide text-amber-300/80">
            Current selection
          </div>
          {row({ id: orphan, model_id: null })}
        </section>
      )}

      {groups.map((g) => {
        const meta = PROVIDER_META[g.provider] ?? PROVIDER_META.other;
        return (
          <section key={g.provider} className="mb-1.5">
            <div className="sticky top-0 z-[1] flex items-center gap-1.5 rounded-lg bg-slate-900 px-2 py-1.5">
              <ProviderIcon provider={g.provider} size={15} />
              <span
                className="text-caption font-medium uppercase tracking-wide"
                style={{ color: `color-mix(in srgb, ${meta.accent} 80%, white)` }}
              >
                {meta.label}
              </span>
              {g.viaProxy ? (
                <span className="text-caption normal-case tracking-normal text-white/35">
                  · via proxy
                </span>
              ) : null}
              <span className="ml-auto text-caption tabular-nums text-white/25">
                {g.models.length}
              </span>
            </div>
            <div className="mt-0.5 grid gap-0.5 sm:grid-cols-2 sm:gap-x-1">
              {g.models.map((m) => row(m))}
            </div>
          </section>
        );
      })}

      {totalShown === 0 && !orphan && (
        <p className="px-3 py-8 text-center text-label text-white/40">
          {query ? "No models match your search." : "No compatible models registered."}
        </p>
      )}
    </>
  );
}
