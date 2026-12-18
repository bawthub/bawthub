"use client";

import clsx from "clsx";
import { Check, ChevronRight, Loader2, RefreshCw, Search, X } from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";

import ProviderIcon from "@/app/chat/ProviderIcon";
import { providerDisplayName } from "./modelProviders";
import { claudeAccountLabel, useProviders } from "@/app/providers/useProviders";
import { accessUseLabel, connectionLabel } from "./modelAccessLabels";
import { defaultRoute, initialRouteSelection, isRouteEligible, isRouteReady } from "./addModelRoutes";
import { EligibilityDot } from "./pickerParts";
import { PopupShell } from "./PopupShell";
import {
  toolsApi,
  type CatalogModel,
  type ModelAccessPath,
  type ModelEndpoint,
  type ModelEndpointRow,
} from "@/app/tools/api";
import { parseContextWindow } from "@/app/tools/modelCatalogValidation";

export interface AddModelForm {
  access_key: string;
  model_id: string;
  alias: string;
  display_name: string;
  description: string;
  context_window: string;
  repo_id: string;
  filename: string;
  price_in: string;
  price_out: string;
  price_cache_read: string;
  price_cache_write: string;
}

const BLANK_FORM: AddModelForm = {
  access_key: "",
  model_id: "",
  alias: "",
  display_name: "",
  description: "",
  context_window: "",
  repo_id: "",
  filename: "",
  price_in: "",
  price_out: "",
  price_cache_read: "",
  price_cache_write: "",
};

interface UpstreamModelEntry {
  id: string;
  description?: string;
  context_length?: number;
}

export interface AddModelDialogProps {
  open: boolean;
  onClose: () => void;
  /** Legacy caller hint. Used only to recommend the initial provider/runtime. */
  suggestedType?: string;
  /** Provider-first hint used by the Models page. */
  suggestedProvider?: string;
  /** Limit provider routes to those runnable by this harness (chat bots: "chat"). */
  suggestedHarness?: string;
  /** Limit provider routes to those this agent bridge runs (claude-code | codex). Wins over suggestedHarness. */
  suggestedAgentBackend?: string;
  /** Setup hands off the exact connection, not just its vendor. */
  suggestedAccessKey?: string;
  /** Admin catalog preparation remains permissive; onboarding requires a usable route. */
  requireUsableRoute?: boolean;
  /** Inline setup recovery keeps the model form mounted and its draft intact. */
  connectionSetup?: ReactNode;
  targetLabel?: string;
  /** Called after the save with the model alias and the raw endpoint (route) row just created. */
  onAdded?: (alias: string, endpoint: ModelEndpointRow) => void | Promise<void>;
}

export function AddModelDialog({
  open,
  onClose,
  suggestedType,
  suggestedProvider,
  suggestedHarness,
  suggestedAgentBackend,
  suggestedAccessKey,
  requireUsableRoute = false,
  connectionSetup,
  targetLabel = "your model library",
  onAdded,
}: AddModelDialogProps) {
  const [form, setForm] = useState<AddModelForm>(BLANK_FORM);
  // The provider tile is chosen before (and independently of) its route.
  const [provider, setProvider] = useState("");
  const { providers: accounts } = useProviders();
  const accountName = (access: ModelAccessPath) => claudeAccountLabel(access.key, accounts ?? []) || connectionLabel(access);
  const [accessPaths, setAccessPaths] = useState<ModelAccessPath[]>([]);
  const [catalogModels, setCatalogModels] = useState<CatalogModel[]>([]);
  const [existingEndpoints, setExistingEndpoints] = useState<ModelEndpoint[]>([]);
  const [loadingProviders, setLoadingProviders] = useState(false);
  const [upstream, setUpstream] = useState<UpstreamModelEntry[]>([]);
  const [emptyHint, setEmptyHint] = useState<string | null>(null);
  const [discovering, setDiscovering] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [discoveryRevision, setDiscoveryRevision] = useState(0);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);
  const [checkingConnection, setCheckingConnection] = useState(false);

  const requestKey = open ? JSON.stringify([suggestedHarness, suggestedAgentBackend, suggestedProvider, suggestedType]) : null;
  const [previousRequestKey, setPreviousRequestKey] = useState<string | null>(null);
  if (previousRequestKey !== requestKey) {
    setPreviousRequestKey(requestKey);
    if (open) {
      setForm(BLANK_FORM);
      setProvider("");
      setQuery("");
      setError(null);
      setLoadingProviders(true);
      setRepairing(false);
    }
  }

  const selectedAccess = accessPaths.find((access) => access.key === form.access_key) ?? null;
  const selectedProvider = selectedAccess?.vendor ?? provider;
  const discoveryProvider = selectedAccess ? discoveryFor(selectedAccess) : null;
  // A local engine that lists its own models (Ollama) uses the model picker, not the GGUF form.
  const isLocal = !discoveryProvider && (Boolean(selectedAccess?.engine_kind) || selectedProvider === "local");
  const discoveryKey = open && discoveryProvider ? `${discoveryProvider}:${selectedProvider}:${discoveryRevision}` : null;
  const [previousDiscoveryKey, setPreviousDiscoveryKey] = useState<string | null>(null);
  if (previousDiscoveryKey !== discoveryKey) {
    setPreviousDiscoveryKey(discoveryKey);
    setUpstream([]);
    setEmptyHint(null);
    setDiscoverError(null);
    setDiscovering(Boolean(discoveryKey));
  }

  const providers = useMemo(() => {
    const groups = new Map<string, ModelAccessPath[]>();
    for (const access of accessPaths) groups.set(access.vendor, [...(groups.get(access.vendor) ?? []), access]);
    return [...groups.entries()].sort((a, b) => providerDisplayName(a[0]).localeCompare(providerDisplayName(b[0])));
  }, [accessPaths]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    // The server takes one filter: an agent bridge's routes, or one harness's.
    const harness = suggestedAgentBackend ? undefined : suggestedHarness;
    const hintType = suggestedType ?? suggestedAgentBackend;
    Promise.all([
      toolsApi.getModelAccessPaths(harness, suggestedAgentBackend),
      toolsApi.getCatalogModels(),
      toolsApi.getModelEndpoints({ harness, agentBackend: suggestedAgentBackend }),
    ])
      .then(([accessData, modelData, endpointData]) => {
        if (cancelled) return;
        const paths = accessData.access_paths ?? [];
        setAccessPaths(paths);
        setCatalogModels(modelData.models ?? []);
        setExistingEndpoints(endpointData.endpoints ?? []);
        // Preselect a route only when it is the one eligible choice (A4);
        // otherwise the route stays an explicit pick. The runtime-only guess
        // yields to the sole connected provider (TASK-2042).
        const opening = initialRouteSelection(paths, { accessKey: suggestedAccessKey, provider: suggestedProvider, runtime: providerForLegacyType(hintType) });
        setProvider(opening.provider);
        setForm((prev) => ({ ...prev, access_key: opening.accessKey }));
      })
      .catch((reason) => { if (!cancelled) setError(reason instanceof Error ? reason.message : "Could not load providers."); })
      .finally(() => { if (!cancelled) setLoadingProviders(false); });
    return () => { cancelled = true; };
  }, [open, suggestedAgentBackend, suggestedHarness, suggestedProvider, suggestedType, suggestedAccessKey]);

  useEffect(() => {
    if (!open || !discoveryProvider) return;
    const controller = new AbortController();
    fetch(`/api/chat/proxy/v1/models/upstream?provider=${encodeURIComponent(discoveryProvider)}`, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) {
          const detail = await response.json().catch(() => null);
          throw new Error(detail?.detail || `Could not list ${providerDisplayName(selectedProvider)} models.`);
        }
        return response.json();
      })
      .then((data: { models?: UpstreamModelEntry[]; empty_hint?: string }) => {
        setUpstream(Array.isArray(data.models) ? data.models : []);
        setEmptyHint(typeof data.empty_hint === "string" ? data.empty_hint : null);
      })
      .catch((reason: Error) => {
        if (reason.name === "AbortError") return;
        setDiscoverError(reason.message || "Model discovery failed.");
        setUpstream([]);
      })
      .finally(() => { if (!controller.signal.aborted) setDiscovering(false); });
    return () => controller.abort();
  }, [discoveryProvider, discoveryRevision, open, selectedProvider]);

  const filteredModels = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return upstream;
    return upstream.filter((model) => model.id.toLowerCase().includes(needle) || (model.description ?? "").toLowerCase().includes(needle));
  }, [query, upstream]);

  const selectProvider = (vendor: string, paths: ModelAccessPath[]) => {
    setProvider(vendor);
    setForm({ ...BLANK_FORM, access_key: defaultRoute(paths)?.key ?? "" });
    setQuery("");
    setError(null);
  };

  const selectModel = (model: UpstreamModelEntry) => {
    const existing = catalogModels.find((item) => item.key === model.id);
    setForm((prev) => ({
      ...prev,
      model_id: model.id,
      // Catalog keys are path segments — sanitize ids that contain slashes
      // (OpenRouter's are "vendor/model"). No-op for plain ids.
      alias: defaultAlias(model.id),
      display_name: friendlyModelName(model.id),
      description: model.description || "",
      context_window: model.context_length
        ? String(model.context_length)
        : existing
          ? String(existing.default_context_window)
          : prev.context_window,
    }));
    setError(null);
  };

  async function checkConnection() {
    setCheckingConnection(true);
    setError(null);
    try {
      const data = await toolsApi.getModelAccessPaths(suggestedAgentBackend ? undefined : suggestedHarness, suggestedAgentBackend);
      setAccessPaths(data.access_paths ?? []);
      setRepairing(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not check connections. Try again.");
    } finally {
      setCheckingConnection(false);
    }
  }

  const save = async () => {
    if (!selectedAccess) return setError(selectedProvider ? "Choose how to connect first." : "Choose a provider first.");
    const modelId = isLocal ? form.filename.trim() : form.model_id.trim();
    if (isLocal && (!form.repo_id.trim() || !form.filename.trim())) return setError("Choose a Hugging Face repo and GGUF filename.");
    if (!isLocal && !modelId) return setError("Choose a model or enter its provider model ID.");
    const alias = form.alias.trim() || defaultAlias(isLocal ? form.filename : modelId);
    if (!alias) return setError("A model name could not be generated.");
    const contextWindow = parseContextWindow(form.context_window);
    if (contextWindow === null) {
      return setError("Context window must be a positive whole number of tokens.");
    }

    const pricing: Record<string, number> = {};
    for (const [field, key] of [["price_in", "input"], ["price_out", "output"], ["price_cache_read", "cache_read"], ["price_cache_write", "cache_write"]] as Array<[keyof AddModelForm, string]>) {
      const raw = String(form[field]).trim();
      if (!raw) continue;
      const amount = Number(raw);
      if (!Number.isFinite(amount) || amount < 0) return setError(`${key.replace("_", " ")} pricing must be a positive number.`);
      pricing[key] = amount;
    }

    setSaving(true);
    setError(null);
    try {
      if (requireUsableRoute) {
        const { access_paths } = await toolsApi.getModelAccessPaths(suggestedAgentBackend ? undefined : suggestedHarness, suggestedAgentBackend);
        setAccessPaths(access_paths);
        const fresh = access_paths.find((path) => path.key === selectedAccess.key);
        if (!fresh || !isRouteReady(fresh)) {
          throw new Error(fresh?.eligibility?.reason ?? "This connection is no longer ready. Fix it below or choose a ready connection; your model details are kept.");
        }
      }
      await toolsApi.putCatalogModel(alias, {
        vendor: selectedAccess.vendor,
        display_name: form.display_name.trim() || friendlyModelName(alias),
        description: form.description.trim() || null,
        default_context_window: contextWindow,
        default_tool_support: null,
      });
      const endpoint = await toolsApi.putModelEndpoint(alias, selectedAccess.key, {
        upstream_model_id: isLocal ? null : modelId,
        serving_config: isLocal
          ? { repo_id: form.repo_id.trim(), filename: form.filename.trim() }
          : selectedAccess.vendor === "kimi"
            ? { provider: "kimi_coding" }
            : {},
        pricing: Object.keys(pricing).length ? pricing : null,
        legacy_type: legacyTypeFor(selectedAccess),
      });
      await onAdded?.(alias, endpoint);
      onClose();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not add model.");
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  const providerPaths = providers.find(([provider]) => provider === selectedProvider)?.[1] ?? [];
  // The connection is a visible choice unless the provider has one route and
  // it is usable (then it is already selected and there is nothing to choose).
  const showRoutes = Boolean(selectedProvider) && !(providerPaths.length === 1 && selectedAccess && isRouteEligible(selectedAccess));
  const alreadyAdded = (modelId: string) => existingEndpoints.some((endpoint) => endpoint.access_path_key === form.access_key && endpoint.upstream_model_id === modelId);
  const routeReady = (path: ModelAccessPath) => requireUsableRoute ? isRouteReady(path) : isRouteEligible(path);
  const readyPaths = providerPaths.filter(routeReady);
  const otherPaths = providerPaths.filter((path) => !routeReady(path));
  const routeChoice = (access: ModelAccessPath) => {
    const chosen = access.key === form.access_key;
    const usable = routeReady(access);
    return (
      <button key={access.key} type="button" role="radio" aria-checked={chosen}
        onClick={() => setForm((current) => requireUsableRoute ? { ...current, access_key: access.key } : { ...BLANK_FORM, access_key: access.key })}
        className={clsx("flex min-h-11 min-w-0 flex-col items-start gap-1 rounded-xl border px-3 py-3 text-left focus-visible:outline-2 focus-visible:outline-cyan-300",
          chosen ? "border-cyan-300/35 bg-cyan-400/10" : "border-white/10 bg-white/[0.03] hover:bg-white/[0.06]")}>
        <span className="flex w-full items-center gap-2">
          <EligibilityDot eligibility={access.eligibility} />
          <span className="min-w-0 flex-1 break-words text-body font-medium text-white/85">{accountName(access)}</span>
          {chosen && <Check className="h-4 w-4 shrink-0 text-cyan-300" />}
        </span>
        <span className="text-caption text-white/65">{usable ? (chosen ? "Selected · Ready" : "Ready") : "Not ready · Optional unless selected"}</span>
        <span className="text-caption text-white/50">{requireUsableRoute ? (access.auth_mechanism === "oauth" ? "Subscription sign-in" : access.engine_kind ? "Local model" : "API key") : accessUseLabel(access)}</span>
        {!requireUsableRoute && <span className="w-full break-words text-caption text-white/50">{access.engine_kind || access.key}{access.base_url ? ` · ${access.base_url.replace(/^https?:\/\//, "")}` : ""}</span>}
        {chosen && !usable && access.eligibility?.reason && <span className="text-caption leading-snug text-amber-100">{access.eligibility.reason}</span>}
      </button>
    );
  };

  return (
    <PopupShell label="Add model" presentation="sheet" zClassName="z-[1100]" onClose={onClose} closeDisabled={saving} stopPointerDown
      overlayClassName="bg-slate-950/70 backdrop-blur-[3px]" panelClassName="!bg-slate-950">
        <div className="flex-none border-b border-white/10 px-4 py-3 sm:px-5">
          <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/20 sm:hidden" />
          <div className="flex items-start gap-3"><div className="min-w-0 flex-1"><h2 className="text-body font-semibold text-white">Add model</h2><p className="mt-1 text-caption text-white/40">Choose a provider, then pick a model to add to {targetLabel}.</p></div><button type="button" onClick={onClose} disabled={saving} aria-label="Close" className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-white/45 hover:bg-white/10 hover:text-white"><X className="h-4 w-4" /></button></div>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain p-4 sm:p-5">
          {repairing && <div className="space-y-4">
            <h3 className="text-title font-semibold">Fix your connection</h3>
            <p className="text-body text-white/70">Connect or reconnect here, then check again. Your model choice and entered details are kept.</p>
            {connectionSetup}
          </div>}
          <div hidden={repairing}>
          <div>
            <p className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">1 · Provider</p>
            {loadingProviders ? <div className="mt-2 flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-4 text-caption text-white/40"><Loader2 className="h-4 w-4 animate-spin" /> Loading configured providers…</div> : <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">{providers.map(([provider, paths]) => {
              const selected = provider === selectedProvider;
              return <button key={provider} type="button" onClick={() => selectProvider(provider, paths)} className={clsx("flex min-h-[58px] items-center gap-2.5 rounded-xl border px-3 text-left transition", selected ? "border-cyan-300/35 bg-cyan-400/10 ring-1 ring-inset ring-cyan-300/10" : "border-white/10 bg-white/[0.03] hover:bg-white/[0.06]")}><span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-white/10 bg-black/20"><ProviderIcon provider={provider} className="h-4.5 w-4.5 text-white/80" /></span><span className="min-w-0 flex-1"><span className="block truncate text-caption font-medium text-white/80">{providerDisplayName(provider)}</span><span className="block truncate text-caption text-white/30">{providerSummary(paths)}</span></span>{selected ? <Check className="h-3.5 w-3.5 shrink-0 text-cyan-300" /> : null}</button>;
            })}</div>}
          </div>

          {showRoutes ? <div className="mt-5 border-t border-white/[0.08] pt-5">
            <p className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">2 · Connection</p>
            <p className="mt-1 text-body text-white/65">Only the selected connection needs to be ready. Other methods are optional.</p>
            <div role="radiogroup" aria-label={`${providerDisplayName(selectedProvider)} connection`} className="mt-3 space-y-3">
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-2">{(requireUsableRoute ? readyPaths : providerPaths).map(routeChoice)}</div>
              {requireUsableRoute && otherPaths.length > 0 && <details open={Boolean(selectedAccess && !routeReady(selectedAccess))} className="rounded-xl border border-white/10 px-3">
                <summary className="flex min-h-11 cursor-pointer items-center text-body text-white/65">Other connection methods ({otherPaths.length}) · optional</summary>
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-2 pb-3">{otherPaths.map(routeChoice)}</div>
              </details>}
            </div>
            {selectedAccess && !routeReady(selectedAccess) && <p role="status" className="mt-2 text-body leading-6 text-amber-100">{requireUsableRoute ? "Fix this connection or select a ready one before adding your bot's model. Your details are kept." : "You can prepare this model now, but bots can't use this connection until it's fixed."}</p>}
          </div> : null}
          {requireUsableRoute && selectedAccess && routeReady(selectedAccess) && <p role="status" className="mt-3 text-body text-emerald-200">Using {accountName(selectedAccess)}. Disconnected alternatives do not block setup.</p>}
          {connectionSetup && <button type="button" onClick={() => setRepairing(true)} className="mt-3 min-h-11 rounded-lg border border-white/20 px-3 text-body text-cyan-100 focus-visible:outline-2 focus-visible:outline-cyan-300">Connect or fix a connection</button>}

          {selectedAccess ? <div className="mt-5 border-t border-white/[0.08] pt-5">
            <div><p className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">{showRoutes ? "3" : "2"} · Model</p><p className="mt-1 text-caption text-white/45">Pick from models available through {providerDisplayName(selectedProvider)}.</p></div>

            {isLocal ? <div className="mt-3 grid gap-3 rounded-xl border border-white/10 bg-white/[0.025] p-3 sm:grid-cols-2"><label className="block"><span className="text-caption text-white/45">Hugging Face repo</span><input value={form.repo_id} onChange={(event) => setForm({ ...form, repo_id: event.target.value })} placeholder="bartowski/Model-GGUF" className={inputClass()} /></label><label className="block"><span className="text-caption text-white/45">GGUF filename</span><input value={form.filename} onChange={(event) => setForm({ ...form, filename: event.target.value, alias: form.alias || defaultAlias(event.target.value), display_name: form.display_name || friendlyModelName(defaultAlias(event.target.value)) })} placeholder="Model-Q4_K_M.gguf" className={inputClass()} /></label></div> : discoveryProvider ? <div className="mt-3"><div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/30" /><input value={query} onChange={(event) => setQuery(event.target.value)} aria-label="Search models" placeholder={`Search ${providerDisplayName(selectedProvider)} models…`} className="w-full rounded-xl border border-white/10 bg-white/[0.04] py-2.5 pl-9 pr-3 text-reading text-white/90 placeholder:text-white/40 focus:border-cyan-300/35 focus:outline-none" /></div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-caption text-white/60" role="status">{discovering ? "Checking provider…" : discoverError ? "Provider lookup failed" : `${upstream.length} models · Provider catalog`}</p>
                <button type="button" onClick={() => setDiscoveryRevision((value) => value + 1)} disabled={discovering} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2 text-caption text-white/70 hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40"><RefreshCw className={clsx("h-3.5 w-3.5", discovering && "animate-spin")} />Refresh</button>
              </div>
              <div className="max-h-80 space-y-1 overflow-y-auto rounded-xl border border-white/[0.08] bg-black/15 p-1.5">{discovering ? <div className="flex items-center justify-center gap-2 py-8 text-caption text-white/35"><Loader2 className="h-4 w-4 animate-spin" /> Looking up models…</div> : discoverError ? <p className="p-3 text-caption text-red-300/75">{discoverError}</p> : filteredModels.length ? filteredModels.map((model) => {
              const selected = model.id === form.model_id;
              const added = alreadyAdded(model.id);
              return (
                <button
                  key={model.id}
                  type="button"
                  disabled={added}
                  aria-pressed={selected}
                  onClick={() => selectModel(model)}
                  className={clsx(
                    "flex min-h-14 w-full items-center gap-3 rounded-lg px-3 py-3 text-left focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-default",
                    selected ? "bg-cyan-400/12 ring-1 ring-inset ring-cyan-300/25" : "enabled:hover:bg-white/[0.05]",
                  )}
                >
                  <span className="min-w-0 flex-1 break-words text-reading font-semibold leading-snug text-white/90 [overflow-wrap:anywhere]">{model.id}</span>
                  {added ? <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-white/[0.06] px-2 py-1 text-caption text-white/60"><Check className="h-3.5 w-3.5" />Added</span> : selected ? <Check className="h-4 w-4 shrink-0 text-cyan-300" /> : <ChevronRight className="h-4 w-4 shrink-0 text-white/45" />}
                </button>
              );
            }) : <p className="px-3 py-8 text-center text-caption text-white/50">{upstream.length === 0 && emptyHint ? emptyHint : "No models match your search."}</p>}</div></div> : <div className="mt-3 rounded-xl border border-white/10 bg-white/[0.025] p-3"><p className="text-caption text-white/45">Automatic model listing is not available for {providerDisplayName(selectedProvider)} yet.</p><label className="mt-3 block"><span className="text-caption text-white/45">Provider model ID</span><input value={form.model_id} onChange={(event) => setForm({ ...form, model_id: event.target.value, alias: form.alias || defaultAlias(event.target.value), display_name: form.display_name || friendlyModelName(event.target.value) })} placeholder="glm-5" className={inputClass()} /></label></div>}

            <label className="mt-3 block"><span className="text-caption font-medium text-white/55">Context window <span className="text-cyan-300/75">required</span></span><input type="number" min="1" step="1" inputMode="numeric" value={form.context_window} onChange={(event) => setForm({ ...form, context_window: event.target.value })} placeholder="Maximum input + output tokens" className={inputClass(true)} /><span className="mt-1 block text-caption leading-relaxed text-white/30">Use the provider&apos;s documented token limit. BawtHub uses this to budget history and output safely.</span></label>

            <details className="mt-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3"><summary className="cursor-pointer text-caption font-medium text-white/45">Advanced details</summary><div className="mt-3 grid gap-3 sm:grid-cols-2"><label><span className="text-caption text-white/40">Catalog name</span><input value={form.alias} onChange={(event) => setForm({ ...form, alias: event.target.value })} placeholder="Generated from the model" className={inputClass(true)} /></label><label><span className="text-caption text-white/40">Display name</span><input value={form.display_name} onChange={(event) => setForm({ ...form, display_name: event.target.value })} className={inputClass()} /></label><label className="sm:col-span-2"><span className="text-caption text-white/40">Description</span><input value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} className={inputClass()} /></label><div className="sm:col-span-2"><span className="text-caption text-white/40">Pricing · USD per 1M tokens</span><div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-4">{([["price_in", "Input"], ["price_out", "Output"], ["price_cache_read", "Cache read"], ["price_cache_write", "Cache write"]] as Array<[keyof AddModelForm, string]>).map(([field, label]) => <label key={field}><span className="text-caption text-white/30">{label}</span><input inputMode="decimal" value={form[field]} onChange={(event) => setForm({ ...form, [field]: event.target.value })} className={inputClass(true)} /></label>)}</div></div></div></details>
          </div> : null}

          </div>
          {error ? <p role="alert" className="mt-3 rounded-lg border border-red-400/25 bg-red-500/10 px-3 py-2 text-body text-red-200">{error}</p> : null}
        </div>

        <div className="flex flex-none gap-2 border-t border-white/10 bg-white/[0.02] p-3 sm:px-5">
          <button type="button" onClick={repairing ? () => setRepairing(false) : onClose} disabled={saving} className="min-h-11 flex-1 rounded-lg border border-white/10 bg-white/5 text-body text-white/75 hover:bg-white/10">{repairing ? "Back to model" : "Cancel"}</button>
          {repairing ? <button type="button" onClick={() => void checkConnection()} disabled={checkingConnection} className="min-h-11 flex-[2] rounded-lg bg-cyan-400/15 px-3 text-body text-cyan-100 disabled:opacity-40">{checkingConnection ? "Checking…" : "Check connection again"}</button> :
          <button type="button" onClick={() => void save()} disabled={saving || loadingProviders || !selectedAccess || (requireUsableRoute && !routeReady(selectedAccess)) || (!isLocal && !form.model_id) || !form.context_window.trim()} className="inline-flex min-h-11 flex-[2] items-center justify-center gap-2 rounded-lg border border-cyan-300/30 bg-cyan-400/15 text-body font-medium text-cyan-100 hover:bg-cyan-400/25 disabled:cursor-not-allowed disabled:opacity-40">{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{saving ? "Adding…" : "Add model"}</button>}
        </div>
    </PopupShell>
  );
}

function discoveryFor(access: ModelAccessPath): string | null {
  if (access.key === "openai-chatgpt-app") return "chatgpt-app";
  if (access.vendor === "anthropic") return "claude-code";
  if (access.vendor === "xai") return "grok";
  if (access.vendor === "openai") return access.auth_mechanism === "oauth" ? "codex" : "openai";
  if (access.vendor === "kimi") return "kimi";
  if (access.vendor === "openrouter") return "openrouter";
  if (access.engine_kind === "ollama" || access.key === "ollama-anthropic") return "ollama";
  return null;
}
function providerForLegacyType(type?: string): string | undefined {
  if (type === "claude-code") return "anthropic";
  if (type === "codex" || type === "openai") return "openai";
  if (type === "grok") return "xai";
  if (type === "gguf") return "local";
  return undefined;
}
function providerSummary(paths: ModelAccessPath[]): string {
  if (paths.some((access) => access.engine_kind)) return paths[0]?.engine_kind ?? "Local runtime";
  const hasApiKey = paths.some((access) => access.auth_mechanism === "api-key");
  const hasSubscription = paths.some((access) => access.auth_mechanism === "oauth");
  if (hasApiKey && hasSubscription) return "API key or subscription";
  if (hasSubscription) return "Subscription";
  return "API key";
}
function legacyTypeFor(access: ModelAccessPath): string { if (access.engine_kind) return "gguf"; if (access.vendor === "kimi") return "claude-code"; if (access.vendor === "xai" && access.protocol === "chat-completions") return "grok"; if (access.protocol === "anthropic-messages") return "claude-code"; if (access.protocol === "responses") return "agent_backend"; return "openai"; }
function defaultAlias(value: string): string { return value.trim().replace(/\.gguf$/i, "").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase(); }
function friendlyModelName(value: string): string { return value.replace(/\.gguf$/i, "").replace(/[-_]+/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()); }
function inputClass(mono = false): string { return clsx("mt-1 w-full rounded-lg border border-white/10 bg-white/[0.04] px-2.5 py-2 text-caption text-white/80 placeholder:text-white/20 focus:border-cyan-300/35 focus:outline-none", mono && "font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace]"); }
