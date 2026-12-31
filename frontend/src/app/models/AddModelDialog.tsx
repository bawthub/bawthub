"use client";

import { requestJson } from "@/lib/apiClient";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import clsx from "clsx";
import { Check, ChevronRight, Loader2, RefreshCw, Search } from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState, type ReactNode } from "react";

import ProviderIcon from "@/app/models/ProviderIcon";
import { accessPathQualifier, isLocalAccess, isOllamaAccess, isOllamaCloudModel, isSameConnection, LLAMA_SERVER_ACCESS, OLLAMA_CLOUD, providerDisplayName } from "./modelProviders";
import ProviderAccountsPanel from "@/app/providers/ProviderAccounts";
import { accountLabel, accountsForVendor, adaptersForVendor, isInferenceAccount, useProviders } from "@/app/providers/useProviders";
import { accessUseLabel, connectionLabel } from "./modelAccessLabels";
import { defaultRoute, initialRouteSelection, isRouteEligible, isRouteReady, oneRoutePerServer } from "./addModelRoutes";
import { EligibilityDot } from "./pickerParts";
import { ADD_CANCEL, ADD_CONFIRM, AddModelShell, inputClass } from "./AddModelShell";
import { OllamaLibraryResults } from "./OllamaLibraryResults";
import { OllamaContextPicker } from "./OllamaContextPicker";
import { OllamaPullRow } from "./OllamaPullRow";
import { setSize } from "./ollamaContext";
import { contextLabel } from "./ollamaLibrary";
import { ContextSizeStep, DEFAULT_CONTEXT_SIZE } from "./ContextSizeStep";
import { exactNameFirst, friendlyModelName, listedModelName, sizedModelName } from "./modelNames";
import { ollamaPullOffer, sameOllamaModel, upstreamUrl } from "./ollamaPull";
import { removeOllamaPull, startOllamaPull, useOllamaPulls, type OllamaPull } from "./ollamaPullsLive";
import {
  toolsApi,
  type CatalogModel,
  type ModelAccessPath,
  type ModelEndpoint,
  type ModelEndpointRow,
} from "@/app/tools/api";
import { parseContextWindow } from "@/app/tools/modelCatalogValidation";
import { accessLaneKindText } from "@/app/tools/modelCatalogPresentation";
import { Notice } from "@/lib/ui/Notice";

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
  /** What the server calls the model; an older server sends none. */
  name?: string;
  /** Only what the name doesn't already say. */
  description?: string;
  /** Missing when the provider doesn't report it. */
  context_length?: number;
  /** The server can't report the real window yet; context_length is a cautious guess. */
  context_estimated?: boolean;
  /** Ollama: the most this model can be set to. */
  context_max?: number;
  /** Ollama lists it, but it runs on Ollama's servers. */
  remote?: boolean;
}

/** A model to open with already picked. */
export interface SuggestedModel {
  id: string;
  /** What messages call it; the id when missing. */
  name?: string;
  contextLength?: number | null;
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
  /** With suggestedAccessKey: the model on it to select, e.g. one that just finished downloading. */
  suggestedModel?: SuggestedModel;
  /** With suggestedAccessKey: add to exactly that account. Provider and
   *  connection steps are hidden and models it already has are left out. */
  lockAccess?: boolean;
  /** The locked account's name as the caller shows it (e.g. "API key"). */
  lockedAccessLabel?: string;
  /** Admin catalog preparation remains permissive; onboarding requires a usable route. */
  requireUsableRoute?: boolean;
  targetLabel?: string;
  /** Chat, Pictures or Video, when the caller adds any of them. Hidden for a locked account. */
  kinds?: ReactNode;
  /** Called after the save with the model alias, the raw endpoint (route) row just created, its name and the connection it was added on. */
  onAdded?: (alias: string, endpoint: ModelEndpointRow, added: { name: string; access: ModelAccessPath }) => void | Promise<void>;
}

export function AddModelDialog({
  open,
  onClose,
  suggestedType,
  suggestedProvider,
  suggestedHarness,
  suggestedAgentBackend,
  suggestedAccessKey,
  suggestedModel,
  lockAccess = false,
  lockedAccessLabel,
  requireUsableRoute = false,
  targetLabel = "your model library",
  kinds,
  onAdded,
}: AddModelDialogProps) {
  const [form, setForm] = useState<AddModelForm>(BLANK_FORM);
  // The provider tile is chosen before (and independently of) its route.
  const [provider, setProvider] = useState("");
  const { providers: accounts } = useProviders();
  const accountName = (access: ModelAccessPath) => accountLabel(access.key, accounts ?? []) || connectionLabel(access);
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
  // Kept apart from the list, which empties while it refreshes.
  const [picked, setPicked] = useState<UpstreamModelEntry | null>(null);
  // The picked Ollama model's context size (TASK-3744); tokens is null until checked or chosen.
  const [sizing, setSizing] = useState<{ access: string; model: string; maximum: number; fallback: number; tokens: number | null } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [repairing, setRepairing] = useState(false);
  // As the connect view opened, so its heading stays put once an account connects there.
  const [firstConnection, setFirstConnection] = useState(false);
  const [checkingConnection, setCheckingConnection] = useState(false);
  // Ollama downloads run on the server (TASK-3733); this window only starts, shows and cancels them.
  const [starting, setStarting] = useState(false);
  const [pullError, setPullError] = useState<{ name: string; message: string } | null>(null);
  // Why a finished download wasn't selected.
  const [pullNotice, setPullNotice] = useState<string | null>(null);
  const pickedSincePull = useRef(false);
  const accessShown = useRef<string | null>(null);
  // The step a choice leads to, scrolled into view once it is drawn.
  const nextStep = useRef<"model" | "size" | null>(null);
  const modelStep = useRef<HTMLDivElement>(null);
  const sizeStep = useRef<HTMLDivElement>(null);

  const requestKey = open ? JSON.stringify([suggestedHarness, suggestedAgentBackend, suggestedProvider, suggestedType, suggestedAccessKey, suggestedModel?.id, lockAccess]) : null;
  const [previousRequestKey, setPreviousRequestKey] = useState<string | null>(null);
  if (previousRequestKey !== requestKey) {
    setPreviousRequestKey(requestKey);
    if (open) {
      setForm(BLANK_FORM);
      setProvider("");
      setQuery("");
      setPicked(null);
      setSizing(null);
      setPullError(null);
      setPullNotice(null);
      setError(null);
      setLoadingProviders(true);
      setRepairing(false);
    }
  }

  const selectedAccess = accessPaths.find((access) => access.key === form.access_key) ?? null;
  const selectedProvider = selectedAccess?.vendor ?? provider;
  const discoveryProvider = selectedAccess ? discoveryFor(selectedAccess) : null;
  const watchedAccess = open && discoveryProvider === "ollama" ? form.access_key : null;
  const pulls = useOllamaPulls(watchedAccess !== null);
  const accessPulls = useMemo(() => watchedAccess ? pulls.filter((item) => isSameConnection(item.access, watchedAccess)) : [], [pulls, watchedAccess]);
  // A local engine that lists its own models (Ollama) uses the model picker, not the GGUF form.
  const isLocal = !discoveryProvider && (Boolean(selectedAccess?.engine_kind) || selectedProvider === "local");
  const pickedModel = picked?.id === form.model_id ? picked : null;
  const runsOnOllamaCloud = (model: UpstreamModelEntry) => selectedAccess !== null && isOllamaAccess(selectedAccess) && (model.remote === true || isOllamaCloudModel(model.id));
  // The account the locked header names: Ollama's cloud models don't run on it.
  const headerVendor = pickedModel && runsOnOllamaCloud(pickedModel) ? OLLAMA_CLOUD : selectedAccess?.vendor;
  const windowEstimated = Boolean(pickedModel?.context_estimated) && form.context_window.trim() === String(pickedModel?.context_length);
  const contextSizing = discoveryProvider === "ollama" && sizing?.access === form.access_key && sizing.model === form.model_id ? sizing : null;
  // Saved when the model was added on another account, or known from the provider.
  const librarySize = pickedModel ? catalogModels.find((item) => item.key === defaultAlias(pickedModel.id))?.default_context_window : null;
  const sizeKnown = Boolean(pickedModel?.context_length || librarySize) && !contextSizing;
  const asksSize = Boolean(pickedModel) && !sizeKnown && !contextSizing;
  const discoveryKey = open && discoveryProvider ? `${discoveryProvider}:${selectedProvider}:${form.access_key}:${discoveryRevision}` : null;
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
      toolsApi.getModelAccessPaths(harness, suggestedAgentBackend, failureShownByCaller()),
      toolsApi.getCatalogModels(undefined, failureShownByCaller()),
      toolsApi.getModelEndpoints({ harness, agentBackend: suggestedAgentBackend }, failureShownByCaller()),
    ])
      .then(([accessData, modelData, endpointData]) => {
        if (cancelled) return;
        const paths = oneRoutePerServer(accessData.access_paths ?? [], suggestedAccessKey);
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

  // Only on the first listing of the suggested connection: Refresh must not undo a pick.
  const preselect = useEffectEvent((models: UpstreamModelEntry[]) => {
    if (suggestedModel && form.access_key === suggestedAccessKey && !form.model_id && !query) pickDownloaded(models, suggestedModel);
  });

  useEffect(() => {
    if (!open || !discoveryProvider) return;
    const controller = new AbortController();
    requestJson<{ models?: UpstreamModelEntry[]; empty_hint?: string }>(upstreamUrl(discoveryProvider, form.access_key),
      failureShownByCaller({ signal: controller.signal }), `Could not list ${providerDisplayName(selectedProvider)} models`)
      .then((data) => {
        const models = Array.isArray(data.models) ? data.models : [];
        setUpstream(models);
        preselect(models);
        setEmptyHint(typeof data.empty_hint === "string" ? data.empty_hint : null);
      })
      .catch((reason: Error) => {
        if (reason.name === "AbortError") return;
        setDiscoverError(reason.message || "Model discovery failed.");
        setUpstream([]);
      })
      .finally(() => { if (!controller.signal.aborted) setDiscovering(false); });
    return () => controller.abort();
  }, [discoveryProvider, discoveryRevision, open, selectedProvider, form.access_key]);

  const filteredModels = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return upstream;
    const found = upstream.filter((model) => [model.id, listedModelName(model), model.description ?? ""].some((text) => text.toLowerCase().includes(needle)));
    return exactNameFirst(found, needle, (model) => [model.id, listedModelName(model)]);
  }, [query, upstream]);

  useEffect(() => {
    const step = nextStep.current === "size" ? sizeStep.current : nextStep.current === "model" ? modelStep.current : null;
    // A model whose size is known has no size step to show.
    if (!step && nextStep.current === "size") nextStep.current = null;
    if (!step) return;
    step.scrollIntoView({ block: nextStep.current === "size" ? "nearest" : "start" });
    // The model step is short until its list arrives, so it is brought up again then.
    if (nextStep.current === "size" || !discovering) nextStep.current = null;
  }, [discovering, form.access_key, form.model_id]);

  const selectProvider = (vendor: string, paths: ModelAccessPath[]) => {
    setProvider(vendor);
    setForm({ ...BLANK_FORM, access_key: defaultRoute(paths)?.key ?? "" });
    nextStep.current = "model";
    setQuery("");
    setError(null);
  };

  const selectModel = (model: UpstreamModelEntry) => {
    // Catalog keys are path segments, so ids that contain slashes are
    // sanitized (OpenRouter's are "vendor/model").
    const alias = defaultAlias(model.id);
    // Saving writes the library's one entry for this model, shared by every account, so what it already says wins.
    const existing = catalogModels.find((item) => item.key === alias);
    setForm((prev) => ({
      ...prev,
      model_id: model.id,
      alias,
      display_name: existing?.display_name || listedModelName(model),
      description: existing ? existing.description ?? "" : model.description || "",
      context_window: String(existing?.default_context_window || model.context_length || DEFAULT_CONTEXT_SIZE),
    }));
    setPicked(model);
    if (model.id !== form.model_id) nextStep.current = "size";
    const maximum = model.context_max;
    setSizing((prev) => !maximum ? null
      : prev?.access === form.access_key && prev.model === model.id ? prev
        : { access: form.access_key, model: model.id, maximum, fallback: model.context_length ?? maximum, tokens: null });
    setError(null);
  };

  async function startPull(name: string, contextLength?: number | null) {
    setPullError(null);
    setPullNotice(null);
    setStarting(true);
    pickedSincePull.current = false;
    try {
      const started = await startOllamaPull(form.access_key, name, contextLength);
      // Already on the server: it can finish before this window sees it running.
      if (started?.state === "done") await finishPull(started);
    } catch (reason) {
      setPullError({ name, message: reason instanceof Error ? reason.message : "Couldn't start the download." });
    } finally {
      setStarting(false);
    }
  }

  /** A download ended while this window watched it: list the model and select it, unless another was picked meanwhile. */
  async function finishPull(done: OllamaPull) {
    const access = done.access;
    const response = await fetch(upstreamUrl("ollama", access), failureShownByCaller({ cache: "no-store" })).catch(() => null);
    const data: { models?: UpstreamModelEntry[] } | null = response?.ok ? await response.json().catch(() => null) : null;
    if (!isSameConnection(accessShown.current, access)) return;
    if (!Array.isArray(data?.models)) {
      setPullNotice(`${done.name ?? done.model} is downloaded, but the model list couldn't be updated. Press Refresh to see it.`);
      return;
    }
    setUpstream(data.models);
    setEmptyHint(null);
    if (!pickedSincePull.current) pickDownloaded(data.models, { id: done.model, name: done.name, contextLength: done.context_length });
  }

  function pickDownloaded(models: UpstreamModelEntry[], wanted: SuggestedModel) {
    const found = models.find((model) => sameOllamaModel(model.id, wanted.id));
    if (!found) return setPullNotice(`${wanted.name ?? wanted.id} is downloaded, but this server doesn't list it as a chat model, so it can't be added here.`);
    setQuery(listedModelName(found));
    selectModel({ ...found, context_length: found.context_length ?? wanted.contextLength ?? undefined });
  }

  const watched = useRef(new Set<string>());
  const watchPulls = useEffectEvent((current: readonly OllamaPull[]) => {
    for (const item of current) {
      if (item.state === "running") {
        if (!watched.current.has(item.id)) pickedSincePull.current = Boolean(form.model_id) && !starting;
        watched.current.add(item.id);
      } else if (watched.current.delete(item.id) && item.state === "done") void finishPull(item);
    }
  });
  useEffect(() => { accessShown.current = watchedAccess; watched.current.clear(); }, [watchedAccess]);
  useEffect(() => { watchPulls(accessPulls); }, [accessPulls]);

  async function checkConnection() {
    setCheckingConnection(true);
    setError(null);
    try {
      const data = await toolsApi.getModelAccessPaths(suggestedAgentBackend ? undefined : suggestedHarness, suggestedAgentBackend, failureShownByCaller());
      setAccessPaths(oneRoutePerServer(data.access_paths ?? [], suggestedAccessKey));
      setRepairing(false);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not check connections. Try again.");
    } finally {
      setCheckingConnection(false);
    }
  }

  const save = async () => {
    if (!selectedAccess) return setError(selectedProvider ? "Choose how to connect first." : "Choose a provider first.");
    let modelId = isLocal ? form.filename.trim() : form.model_id.trim();
    if (isLocal && (!form.repo_id.trim() || !form.filename.trim())) return setError("Choose a Hugging Face repo and GGUF filename.");
    if (!isLocal && !modelId) return setError("Choose a model or enter its provider model ID.");
    let alias = form.alias.trim() || defaultAlias(isLocal ? form.filename : modelId);
    if (!alias) return setError("A model name could not be generated.");
    const contextWindow = contextSizing ? contextSizing.tokens : parseContextWindow(form.context_window);
    if (contextWindow === null) {
      return setError("Context size must be a positive whole number of tokens.");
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
        const { access_paths } = await toolsApi.getModelAccessPaths(suggestedAgentBackend ? undefined : suggestedHarness, suggestedAgentBackend, failureShownByCaller());
        setAccessPaths(oneRoutePerServer(access_paths, suggestedAccessKey));
        const fresh = access_paths.find((path) => path.key === selectedAccess.key);
        if (!fresh || !isRouteReady(fresh)) {
          throw new Error(fresh?.eligibility?.reason ?? "This connection is no longer ready. Fix it below or choose a ready connection; your model details are kept.");
        }
      }
      let displayName = form.display_name.trim();
      if (contextSizing) {
        const sized = await setSize(contextSizing.access, modelId, contextWindow);
        // Names nobody edited follow the version that serves this size.
        if (alias === defaultAlias(modelId)) alias = defaultAlias(sized);
        if (pickedModel && displayName === listedModelName(pickedModel)) displayName = sizedModelName(pickedModel, sized);
        modelId = sized;
      }
      const name = displayName || friendlyModelName(alias);
      await toolsApi.putCatalogModel(alias, {
        vendor: selectedAccess.vendor,
        display_name: name,
        description: form.description.trim() || null,
        default_context_window: contextWindow,
        default_tool_support: catalogModels.find((item) => item.key === alias)?.default_tool_support ?? null,
      }, failureShownByCaller());
      const endpoint = await toolsApi.putModelEndpoint(alias, selectedAccess.key, {
        upstream_model_id: isLocal ? null : modelId,
        serving_config: isLocal
          ? { repo_id: form.repo_id.trim(), filename: form.filename.trim() }
          : selectedAccess.vendor === "kimi"
            ? { provider: "kimi_coding" }
            : isOllamaAccess(selectedAccess)
              ? { context_estimated: !contextSizing && windowEstimated }
              : {},
        pricing: Object.keys(pricing).length ? pricing : null,
        legacy_type: legacyTypeFor(selectedAccess),
      }, failureShownByCaller());
      await onAdded?.(alias, endpoint, { name, access: selectedAccess });
      const added = accessPulls.find((item) => item.state === "done" && sameOllamaModel(item.model, form.model_id));
      if (added) void removeOllamaPull(added.id).catch(() => {});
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
  // A lane's own "Add model" adds to exactly that account: nothing to choose
  // before the model, and models it already has are not offered (TASK-3709).
  const locked = lockAccess && Boolean(suggestedAccessKey);
  const showRoutes = !locked && Boolean(selectedProvider) && !(providerPaths.length === 1 && selectedAccess && isRouteEligible(selectedAccess));
  const alreadyAdded = (model: UpstreamModelEntry) => existingEndpoints.some((endpoint) => endpoint.access_path_key === form.access_key && (endpoint.upstream_model_id === model.id || (!endpoint.upstream_model_id && endpoint.model_key === defaultAlias(model.id))));
  const offeredModels = locked ? filteredModels.filter((model) => !alreadyAdded(model)) : filteredModels;
  const hiddenAdded = locked ? upstream.filter(alreadyAdded).length : 0;
  const modelCount = upstream.length - hiddenAdded;
  const shownPulls = accessPulls.filter((item) => item.state !== "done");
  const downloading = shownPulls.some((item) => item.state === "running");
  const pullOffer = discoveryProvider === "ollama" && !discovering && !discoverError ? ollamaPullOffer(query, upstream.map((model) => model.id), pullError?.name) : null;
  // The model comes from a list, so nothing is asked about it before one is picked.
  const listsModels = !isLocal && Boolean(discoveryProvider);
  const showLibrary = discoveryProvider === "ollama" && !discovering && !discoverError && Boolean(query.trim()) && !upstream.some((model) => model.id === query.trim() || model.name === query.trim());
  const pullPanel = shownPulls.length ? (
    <div className="mt-2 divide-y divide-white/[0.08] rounded-xl border border-white/10 bg-white/[0.025]">
      {shownPulls.map((item) => <OllamaPullRow key={item.id} pull={item} className="py-0.5 pl-3 pr-1" />)}
      {downloading ? <p className="px-3 py-2 text-caption text-white/60">You can close this window. Follow the download in Models.</p> : null}
    </div>
  ) : pullNotice ? (
    <p role="status" className="mt-2 rounded-xl border border-white/10 bg-white/[0.025] p-3 text-body text-white/75 [overflow-wrap:anywhere]">{pullNotice}</p>
  ) : null;
  // The connect view lists every account when nothing is chosen, or the provider (e.g. Custom) has none of its own.
  const accountsVendor = adaptersForVendor(selectedProvider).length ? selectedProvider : null;
  // A credential that stopped working says "error", which is one to fix.
  const nothingConnected = accounts != null && (accountsVendor ? accountsForVendor(accountsVendor, accounts) : accounts)
    .filter(isInferenceAccount).every((account) => account.connection.status === "disconnected");
  const routeReady = (path: ModelAccessPath) => requireUsableRoute ? isRouteReady(path) : isRouteEligible(path);
  const readyPaths = providerPaths.filter(routeReady);
  const otherPaths = providerPaths.filter((path) => !routeReady(path));
  const routeChoice = (access: ModelAccessPath) => {
    const chosen = access.key === form.access_key;
    const usable = routeReady(access);
    const account = accountName(access);
    const kind = access.auth_mechanism === "oauth" ? "Subscription sign-in" : isLocalAccess(access) ? "Local model" : "API key";
    // An account the cards share can't tell them apart, so it moves out of the title.
    const shared = !requireUsableRoute && providerPaths.some((path) => path.key !== access.key && accountName(path) === account);
    return (
      <button key={access.key} type="button" role="radio" aria-checked={chosen}
        onClick={() => {
          setForm((current) => requireUsableRoute ? { ...current, access_key: access.key } : { ...BLANK_FORM, access_key: access.key });
          if (!chosen) nextStep.current = "model";
        }}
        className={clsx("flex min-h-11 min-w-0 flex-col items-start gap-1 rounded-xl border px-3 py-3 text-left focus-visible:outline-2 focus-visible:outline-cyan-300",
          chosen ? "border-cyan-300/35 bg-cyan-400/10" : "border-white/10 bg-white/[0.03] hover:bg-white/[0.06]")}>
        <span className="flex w-full items-center gap-2">
          <EligibilityDot eligibility={access.eligibility} />
          <span className="min-w-0 flex-1 break-words text-body font-medium text-white/85">{requireUsableRoute ? account : shared ? accessUseLabel(access) : `${accessUseLabel(access)} · ${account}`}</span>
          {chosen && <Check className="h-4 w-4 shrink-0 text-cyan-300" />}
        </span>
        <span className="text-caption text-white/65">{usable ? (chosen ? "Selected · Ready" : "Ready") : "Not ready · Optional unless selected"}</span>
        <span className="text-caption text-white/50">{shared ? `${account} · ${kind}` : kind}</span>
        {!requireUsableRoute && <span className="w-full break-words text-caption text-white/50">{isOllamaAccess(access) ? "Ollama" : access.key === LLAMA_SERVER_ACCESS ? "llama.cpp" : access.engine_kind || access.key}{access.base_url ? ` · ${access.base_url.replace(/^https?:\/\//, "")}` : ""}</span>}
        {chosen && !usable && access.eligibility?.reason && <span className="text-caption leading-snug text-amber-100">{access.eligibility.reason}</span>}
      </button>
    );
  };

  return (
    <AddModelShell onClose={onClose} busy={saving} error={error} kinds={locked ? undefined : kinds}
      subtitle={locked ? "Pick a model to add." : kinds ? undefined : `Choose a provider, then pick a model for ${targetLabel}.`}
      footer={<>
        <button type="button" onClick={repairing ? () => setRepairing(false) : onClose} disabled={saving} className={ADD_CANCEL}>{repairing ? "Back to model" : downloading ? "Close" : "Cancel"}</button>
        {repairing ? <button type="button" onClick={() => void checkConnection()} disabled={checkingConnection} className="min-h-11 flex-[2] rounded-lg bg-cyan-400/15 px-3 text-body text-cyan-100 disabled:opacity-40">{checkingConnection ? "Checking…" : "Check connection again"}</button> :
        <button type="button" onClick={() => void save()} disabled={saving || loadingProviders || !selectedAccess || (requireUsableRoute && !routeReady(selectedAccess)) || (!isLocal && !form.model_id) || (contextSizing ? contextSizing.tokens === null : !form.context_window.trim())} className={ADD_CONFIRM}>{saving ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{saving ? "Adding…" : "Add model"}</button>}
      </>}>
          {repairing && <div className="space-y-4">
            <h3 className="text-title font-semibold">{firstConnection ? `Connect ${accountsVendor ? providerDisplayName(accountsVendor) : "a provider"}` : "Fix your connection"}</h3>
            <p className="text-body text-white/70">{firstConnection ? "Finish setup below, then press “Check connection again”." : "Connect or reconnect here, then check again. Your model choice and entered details are kept."}</p>
            <ProviderAccountsPanel vendor={accountsVendor} include={isInferenceAccount} />
          </div>}
          <div hidden={repairing}>
          {locked ? (loadingProviders ? <div className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-4 text-caption text-white/40"><Loader2 className="h-4 w-4 animate-spin" /> Loading account…</div>
            : selectedAccess ? <div className="flex min-h-[58px] items-center gap-2.5 rounded-xl border border-white/10 bg-white/[0.03] px-3"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-white/10 bg-black/20"><ProviderIcon provider={headerVendor} className="h-4.5 w-4.5 text-white/80" /></span><span className="min-w-0 flex-1"><span className="block truncate text-body font-medium text-white/85">{providerDisplayName(headerVendor)} · {lockedAccessLabel || accountName(selectedAccess)}</span><span className="block truncate text-caption text-white/45">{headerVendor === OLLAMA_CLOUD ? "Runs on Ollama’s servers" : accessLaneKindText(selectedAccess)}{isRouteEligible(selectedAccess) ? "" : " · not ready"}</span></span><EligibilityDot eligibility={selectedAccess.eligibility} /></div>
            : <Notice tone="warning" live>That account is no longer set up. Close this and use Add model at the top of the library.</Notice>) : null}
          {selectedAccess && locked && !isRouteEligible(selectedAccess) ? <p role="status" className="mt-2 text-body leading-6 text-amber-100">You can prepare this model now, but bots can&apos;t use this account until it&apos;s fixed.</p> : null}
          {locked ? null : <div>
            <p className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">1 · Provider</p>
            {loadingProviders ? <div className="mt-2 flex items-center gap-2 rounded-xl border border-white/10 bg-white/[0.03] p-4 text-caption text-white/40"><Loader2 className="h-4 w-4 animate-spin" /> Loading configured providers…</div> : <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">{providers.map(([provider, paths]) => {
              const selected = provider === selectedProvider;
              return <button key={provider} type="button" onClick={() => selectProvider(provider, paths)} className={clsx("flex min-h-[58px] items-center gap-2.5 rounded-xl border px-3 text-left transition", selected ? "border-cyan-300/35 bg-cyan-400/10 ring-1 ring-inset ring-cyan-300/10" : "border-white/10 bg-white/[0.03] hover:bg-white/[0.06]")}><span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-white/10 bg-black/20"><ProviderIcon provider={provider} className="h-4.5 w-4.5 text-white/80" /></span><span className="min-w-0 flex-1"><span className="block truncate text-caption font-medium text-white/80">{providerDisplayName(provider)}</span><span className="block truncate text-caption text-white/30">{providerSummary(paths)}</span></span>{selected ? <Check className="h-3.5 w-3.5 shrink-0 text-cyan-300" /> : null}</button>;
            })}</div>}
          </div>}

          {showRoutes ? <div className="mt-5 border-t border-white/[0.08] pt-5">
            <p className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">2 · Connection</p>
            <p className="mt-1 text-body text-white/65">Pick the account this model should use.</p>
            <div role="radiogroup" aria-label={`${providerDisplayName(selectedProvider)} connection`} className="mt-3 space-y-3">
              <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-2">{(requireUsableRoute ? readyPaths : providerPaths).map(routeChoice)}</div>
              {requireUsableRoute && otherPaths.length > 0 && <details open={Boolean(selectedAccess && !routeReady(selectedAccess))} className="rounded-xl border border-white/10 px-3">
                <summary className="flex min-h-11 cursor-pointer items-center text-body text-white/65">Other connection methods ({otherPaths.length}) · optional</summary>
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,14rem),1fr))] gap-2 pb-3">{otherPaths.map(routeChoice)}</div>
              </details>}
            </div>
            {selectedAccess && !routeReady(selectedAccess) && <p role="status" className="mt-2 text-body leading-6 text-amber-100">{requireUsableRoute ? "Fix this connection or select a ready one before adding your bot's model. Your details are kept." : "You can prepare this model now, but bots can't use this connection until it's fixed."}</p>}
          </div> : null}
          {requireUsableRoute && !locked && !showRoutes && selectedAccess && routeReady(selectedAccess) && <p role="status" className="mt-3 flex items-center gap-2 text-body text-white/75"><EligibilityDot eligibility={selectedAccess.eligibility} />Connected with {accountName(selectedAccess)}</p>}
          {/* A locked account only needs it when that account isn't ready. The form stays mounted meanwhile, so nothing entered is lost. */}
          {(!locked || (selectedAccess && !routeReady(selectedAccess))) && <button type="button" onClick={() => { setFirstConnection(nothingConnected); setRepairing(true); }} className="mt-3 min-h-11 rounded-lg border border-white/20 px-3 text-body text-cyan-100 focus-visible:outline-2 focus-visible:outline-cyan-300">Connect or fix a connection</button>}

          {selectedAccess ? <div ref={modelStep} className="mt-5 border-t border-white/[0.08] pt-5">
            <p className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">{locked ? "Model" : `${showRoutes ? "3" : "2"} · Model`}</p>

            {isLocal ? <div className="mt-3 grid gap-3 rounded-xl border border-white/10 bg-white/[0.025] p-3 sm:grid-cols-2"><label className="block"><span className="text-caption text-white/45">Hugging Face repo</span><input value={form.repo_id} onChange={(event) => setForm({ ...form, repo_id: event.target.value })} placeholder="bartowski/Model-GGUF" className={inputClass()} /></label><label className="block"><span className="text-caption text-white/45">GGUF filename</span><input value={form.filename} onChange={(event) => setForm({ ...form, filename: event.target.value, alias: form.alias || defaultAlias(event.target.value), display_name: form.display_name || friendlyModelName(defaultAlias(event.target.value)) })} placeholder="Model-Q4_K_M.gguf" className={inputClass()} /></label></div> : discoveryProvider ? <div className="mt-3"><div className="relative"><Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-white/30" /><input value={query} onChange={(event) => { setQuery(event.target.value); setPullError(null); setPullNotice(null); }} aria-label="Search models" placeholder={discoveryProvider === "ollama" ? "Search Ollama and Hugging Face, or paste a link…" : `Search ${providerDisplayName(selectedProvider)} models…`} className="w-full rounded-xl border border-white/10 bg-white/[0.04] py-2.5 pl-9 pr-3 text-reading text-white/90 placeholder:text-white/40 focus:border-cyan-300/35 focus:outline-none" /></div>
              <div className="flex items-center justify-between gap-2">
                <p className="text-caption text-white/60" role="status">{discovering ? "Checking provider…" : discoverError ? "Provider lookup failed" : `${modelCount} ${modelCount === 1 ? "model" : "models"}${hiddenAdded ? ` · ${hiddenAdded} already added` : ""}`}</p>
                <button type="button" onClick={() => { setPullNotice(null); setDiscoveryRevision((value) => value + 1); }} disabled={discovering} className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg px-2 text-caption text-white/70 hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:opacity-40"><RefreshCw className={clsx("h-3.5 w-3.5", discovering && "animate-spin")} />Refresh</button>
              </div>
              <div className="max-h-80 space-y-1 overflow-y-auto rounded-xl border border-white/[0.08] bg-black/15 p-1.5">{discovering ? <div className="flex items-center justify-center gap-2 py-8 text-caption text-white/35"><Loader2 className="h-4 w-4 animate-spin" /> Looking up models…</div> : discoverError ? <p className="p-3 text-caption text-red-300/75">{discoverError}</p> : offeredModels.length ? offeredModels.map((model) => {
              const selected = model.id === form.model_id;
              const added = alreadyAdded(model);
              const name = listedModelName(model);
              // Ollama's sizes come from the next step, so a row there has none.
              const size = model.context_length && !model.context_max && !model.context_estimated ? contextLabel(model.context_length) : null;
              const cloud = runsOnOllamaCloud(model);
              const detail = [cloud ? providerDisplayName(OLLAMA_CLOUD) : null, model.id === name ? null : model.id, size].filter(Boolean).join(" · ");
              return (
                <button
                  key={model.id}
                  type="button"
                  disabled={added}
                  aria-pressed={selected}
                  onClick={() => { pickedSincePull.current = true; selectModel(model); }}
                  className={clsx(
                    "flex min-h-14 w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-default",
                    selected ? "bg-cyan-400/12 ring-1 ring-inset ring-cyan-300/25" : "enabled:hover:bg-white/[0.05]",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-reading font-semibold leading-snug text-white/90 [overflow-wrap:anywhere]">{name}</span>
                    {model.description ? <span className="mt-0.5 block text-caption text-white/60 [overflow-wrap:anywhere]">{model.description}</span> : null}
                    {detail ? <span className="mt-0.5 block text-caption text-white/60 [overflow-wrap:anywhere]">{cloud ? <ProviderIcon provider={OLLAMA_CLOUD} className="mr-1 inline h-3.5 w-3.5 align-[-2px]" /> : null}{detail}</span> : null}
                  </span>
                  {added ? <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-white/[0.06] px-2 py-1 text-caption text-white/60"><Check className="h-3.5 w-3.5" />Added</span> : selected ? <Check className="h-4 w-4 shrink-0 text-cyan-300" /> : <ChevronRight className="h-4 w-4 shrink-0 text-white/45" />}
                </button>
              );
            }) : showLibrary ? null : <p className="px-3 py-8 text-center text-caption text-white/50">{upstream.length === 0 && emptyHint ? emptyHint : locked && hiddenAdded && !query.trim() ? "Every model this account offers is already added." : "No models match your search."}</p>}
            {showLibrary ? <OllamaLibraryResults query={query} access={form.access_key} pulled={upstream.map((model) => model.id)} fallbackName={pullOffer} busy={starting || downloading} error={pullError?.message ?? null} onDownload={(name, contextLength) => void startPull(name, contextLength)} /> : null}</div>{pullPanel}</div> : <div className="mt-3 rounded-xl border border-white/10 bg-white/[0.025] p-3"><p className="text-caption text-white/45">Automatic model listing is not available for {providerDisplayName(selectedProvider)} yet.</p><label className="mt-3 block"><span className="text-caption text-white/45">Provider model ID</span><input value={form.model_id} onChange={(event) => setForm({ ...form, model_id: event.target.value, alias: form.alias || defaultAlias(event.target.value), display_name: form.display_name || friendlyModelName(event.target.value) })} placeholder="glm-5" className={inputClass()} /></label></div>}

            {contextSizing ? <div ref={sizeStep} className="scroll-mb-4"><OllamaContextPicker key={`${contextSizing.access}:${contextSizing.model}`} heading={locked ? "Context size" : `${showRoutes ? "4" : "3"} · Context size`}
              access={contextSizing.access} model={contextSizing.model} maximum={contextSizing.maximum} fallback={contextSizing.fallback}
              value={contextSizing.tokens} onChange={(tokens) => setSizing({ ...contextSizing, tokens })} saving={saving} /></div>
              : asksSize ? <div ref={sizeStep} className="scroll-mb-4"><ContextSizeStep key={form.model_id} heading={locked ? "Context size" : `${showRoutes ? "4" : "3"} · Context size`}
                provider={providerDisplayName(selectedProvider)} value={form.context_window} disabled={saving} onChange={(context_window) => setForm({ ...form, context_window })} /></div>
              : listsModels ? null
              : <label className="mt-3 block"><span className="text-caption font-medium text-white/55">Context window <span className="text-cyan-300/75">required</span></span><input type="number" min="1" step="1" inputMode="numeric" value={form.context_window} onChange={(event) => setForm({ ...form, context_window: event.target.value })} placeholder="Maximum input + output tokens" className={inputClass(true)} /><span className="mt-1 block text-caption leading-relaxed text-white/30">Use the provider&apos;s documented token limit. BawtHub uses this to budget history and output safely.</span></label>}

            {listsModels && !pickedModel ? null : <details className="mt-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3"><summary className="cursor-pointer text-caption font-medium text-white/45">Advanced details</summary><div className="mt-3 grid gap-3 sm:grid-cols-2"><label><span className="text-caption text-white/40">Name in BawtHub</span><input value={form.display_name} onChange={(event) => setForm({ ...form, display_name: event.target.value })} className={inputClass()} /></label><label><span className="text-caption text-white/40">Catalog name</span><input value={form.alias} onChange={(event) => setForm({ ...form, alias: event.target.value })} placeholder="Generated from the model" className={inputClass(true)} /></label>{sizeKnown ? <label className="sm:col-span-2"><span className="text-caption text-white/40">Context size</span><input type="number" min="1" step="1" inputMode="numeric" value={form.context_window} onChange={(event) => setForm({ ...form, context_window: event.target.value })} className={inputClass(true)} />{windowEstimated ? <span role="status" className="mt-1 block text-caption leading-relaxed text-amber-100">Ollama can&apos;t report this model&apos;s real window until it has run, so this is a safe value. BawtHub corrects it after the first use.</span> : <span className="mt-1 block text-caption leading-relaxed text-white/60">{librarySize ? "Saved when you added this model before. Changing it here changes it everywhere." : isOllamaAccess(selectedAccess) ?"What your Ollama server gives this model, which can be less than the model's maximum." : `Reported by ${providerDisplayName(selectedProvider)}. Only change it if you know it's wrong.`}</span>}</label> : null}<label className="sm:col-span-2"><span className="text-caption text-white/40">Description</span><input value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} className={inputClass()} /></label><div className="sm:col-span-2"><span className="text-caption text-white/40">Pricing · USD per 1M tokens</span><div className="mt-1 grid grid-cols-2 gap-2 sm:grid-cols-4">{([["price_in", "Input"], ["price_out", "Output"], ["price_cache_read", "Cache read"], ["price_cache_write", "Cache write"]] as Array<[keyof AddModelForm, string]>).map(([field, label]) => <label key={field}><span className="text-caption text-white/30">{label}</span><input inputMode="decimal" value={form[field]} onChange={(event) => setForm({ ...form, [field]: event.target.value })} className={inputClass(true)} /></label>)}</div></div></div></details>}
          </div> : null}

          </div>
    </AddModelShell>
  );
}

function discoveryFor(access: ModelAccessPath): string | null {
  if (access.key === "openai-chatgpt-app") return "chatgpt-app";
  if (access.vendor === "anthropic") return "claude-code";
  if (access.vendor === "xai") return "grok";
  if (access.vendor === "openai") return access.auth_mechanism === "oauth" ? "codex" : "openai";
  if (access.vendor === "kimi") return "kimi";
  if (access.vendor === "openrouter") return "openrouter";
  if (isOllamaAccess(access)) return "ollama";
  if (access.key === LLAMA_SERVER_ACCESS) return "llama-server";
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
  const engines = paths.filter(isLocalAccess);
  if (engines.length) return [...new Set(engines.map(accessPathQualifier))].join(", ");
  const hasApiKey = paths.some((access) => access.auth_mechanism === "api-key");
  const hasSubscription = paths.some((access) => access.auth_mechanism === "oauth");
  if (hasApiKey && hasSubscription) return "API key or subscription";
  if (hasSubscription) return "Subscription";
  return "API key";
}
function legacyTypeFor(access: ModelAccessPath): string { if (access.engine_kind) return "gguf"; if (access.vendor === "kimi") return "claude-code"; if (access.vendor === "xai" && access.protocol === "chat-completions") return "grok"; if (access.protocol === "anthropic-messages") return "claude-code"; if (access.protocol === "responses") return "agent_backend"; return "openai"; }
function defaultAlias(value: string): string { return value.trim().replace(/\.gguf$/i, "").replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").toLowerCase(); }
