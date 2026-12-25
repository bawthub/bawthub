"use client";

import { combinedRoutePayload, isGgufRoute, parseCombinedPricing } from "./modelCatalogCombined";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import clsx from "clsx";
import {
  ChevronDown,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  ServerCog,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { notify } from "@/app/notifications";
import { notifyRequestFailure } from "@/app/notifications/notifyRequestFailure";
import {
  AddModelDialog,
  Button,
  FormSheet,
  Input,
  PopupShell,
  Select,
  Textarea,
  accessPathQualifier,
  providerDisplayName,
} from "@/lib/ui";
import type { SuggestedModel } from "@/lib/ui/AddModelDialog";
import { useOllamaPulls, type OllamaPull } from "@/lib/ui/ollamaPullsLive";
import { isLocalAccess, isOllamaAccess } from "@/lib/ui/modelProviders";
import ProviderIcon from "@/app/chat/ProviderIcon";
import { modelOptional } from "@/app/(app)/(dashboard)/tools/bots/_lib/modelRule";
import ProviderAccountsPanel, { ProviderAccountCard } from "@/app/providers/ProviderConnections";
import { claudeAccountLabel, accountsForVendor, accountsState, adaptersForVendor, unclaimedModelAccounts, useProviders, type AccountsState, type ProviderDescriptor } from "@/app/providers/useProviders";
import { Link } from "react-router-dom";
import {
  toolsApi,
  type CatalogModel,
  type ModelAccessPath,
  type ModelEndpoint,
} from "@/app/tools/api";
import { selectProviderAccessPath } from "@/app/tools/modelCatalogSelection";
import { parseCompactThreshold, parseContextWindow, parsePricingThreshold } from "@/app/tools/modelCatalogValidation";
import { accessLaneKind, accessLaneKindText, harnessName, isProviderExpanded, loadProviderExpansion, prioritizePopulatedProviders, providersWithPendingLogin, saveProviderExpansion } from "@/app/tools/modelCatalogPresentation";
import { readPendingBrowserLogin } from "@/app/providers/browserOauthPending";
import { type BotDropTarget, BotModelDragProvider } from "@/app/tools/botModelDrag";
import { type MovableBot, useBotModelMove } from "@/app/tools/useBotModelMove";
import { type AccessLane, ModelRouteOptions, ProviderAccessLanes, UnusedAccessShortcuts, accessLaneLabels, buildAccessLanes, laneInUse } from "./ProviderAccessLanes";
import { BotRouteMap } from "./BotRouteMap";
import { jobsLeftBehindNote, useJobModel } from "./jobModel";
import { serverErrorAlreadyShown } from "@/lib/requestError";
import { endpointName } from "@/lib/ui/endpointOptions";

type AdminLane = "models" | "access" | "endpoints";
type CatalogAction = { action: () => Promise<unknown>; successMessage?: string };
type EditorKind = "model" | "access" | "endpoint" | "combined";

const PROVIDER_OPTIONS = [
  { value: "anthropic", label: "Anthropic" },
  { value: "openai", label: "OpenAI" },
  { value: "xai", label: "xAI" },
  { value: "zai", label: "Z.ai" },
  { value: "openrouter", label: "OpenRouter" },
  { value: "local", label: "Local" },
];
const AUTH_OPTIONS = [
  { value: "oauth", label: "Subscription / OAuth" },
  { value: "api-key", label: "API key" },
  { value: "none", label: "No authentication" },
];
const ENGINE_OPTIONS = [
  { value: "", label: "Provider hosted" },
  { value: "llama-cpp", label: "llama.cpp" },
  { value: "vllm", label: "vLLM" },
  { value: "ollama", label: "Ollama" },
];
const TOOL_SUPPORT_OPTIONS = [
  { value: "", label: "Automatic (recommended)" },
  { value: "native", label: "Native tool calling" },
  { value: "react", label: "ReAct" },
  { value: "xml", label: "XML tools" },
  { value: "none", label: "No tools" },
];
const PROTOCOL_OPTIONS = [
  { value: "chat-completions", label: "Chat Completions" },
  { value: "responses", label: "Responses API" },
  { value: "anthropic-messages", label: "Anthropic Messages" },
] as Array<{ value: ModelAccessPath["protocol"]; label: string }>;

const EMPTY_MODEL = {
  key: "",
  vendor: "",
  display_name: "",
  description: "",
  default_context_window: "",
  compact_threshold: "",
  pricing_threshold: "",
  default_tool_support: "",
};
const EMPTY_ACCESS = {
  key: "",
  vendor: "",
  protocol: "chat-completions" as ModelAccessPath["protocol"],
  base_url: "",
  auth_mechanism: "api-key",
  engine_kind: "",
  system_prompt_overrides: {} as Record<string, string>,
  claude_proxy_system_prompt: "",
};
const EMPTY_ENDPOINT = {
  endpoint_id: undefined as number | undefined,
  model_key: "",
  access_key: "",
  upstream_model_id: "",
  context_window_override: "",
  tool_support_override: "",
  serving_config: "{}",
  pricing: "",
  legacy_type: "",
};
const EMPTY_MODELS: CatalogModel[] = [];
const EMPTY_ACCESS_PATHS: ModelAccessPath[] = [];
const EMPTY_ENDPOINTS: ModelEndpoint[] = [];
const EMPTY_COMBINED = {
  model_key: "",
  vendor: "",
  display_name: "",
  description: "",
  upstream_model_id: "",
  repo_id: "",
  filename: "",
  context_window: "",
  compact_threshold: "",
  pricing_threshold: "",
  default_tool_support: "",
  tool_support: "",
  price_in: "",
  price_out: "",
  price_cache_read: "",
  price_cache_write: "",
};

/** Expands account controls once a credential descriptor reports connected. */
const EMPTY_ACCOUNTS: ProviderDescriptor[] = [];

export default function ModelCatalogAdmin() {
  const qc = useQueryClient();
  const [providerExpansion, setProviderExpansionState] = useState<Record<string, boolean>>(() => loadProviderExpansion(typeof window === "undefined" ? null : window.localStorage));
  const setProviderExpansion = (update: (current: Record<string, boolean>) => Record<string, boolean>) =>
    setProviderExpansionState((current) => {
      const next = update(current);
      saveProviderExpansion(typeof window === "undefined" ? null : window.localStorage, next);
      return next;
    });
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupProvider, setSetupProvider] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [addProvider, setAddProvider] = useState<string | undefined>();
  const [addAccessKey, setAddAccessKey] = useState<string | undefined>();
  const [addModel, setAddModel] = useState<SuggestedModel | undefined>();
  const [managing, setManaging] = useState<{ lane: AccessLane; row: AccessLane["rows"][number] } | null>(null);
  const [combinedEditorOpen, setCombinedEditorOpen] = useState(false);
  const [accessEditorOpen, setAccessEditorOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const { providers: accountConnections, loading: accountsLoading, error: accountsError, refresh: refreshAccounts } = useProviders();
  const accounts = accountConnections ?? EMPTY_ACCOUNTS;
  const [adminLane, setAdminLane] = useState<AdminLane>("models");
  const [validationErrors, setValidationErrors] = useState<Partial<Record<EditorKind, string>>>({});
  const validationError = (editor: EditorKind, message?: string) =>
    setValidationErrors((current) => ({ ...current, [editor]: message }));
  const [modelForm, setModelForm] = useState(EMPTY_MODEL);
  const [accessForm, setAccessForm] = useState(EMPTY_ACCESS);
  const [endpointForm, setEndpointForm] = useState(EMPTY_ENDPOINT);
  const [combinedForm, setCombinedForm] = useState(EMPTY_COMBINED);
  const [combinedRoutes, setCombinedRoutes] = useState<ModelEndpoint[]>([]);
  const [combinedInitial, setCombinedInitial] = useState(EMPTY_COMBINED);

  const modelsQuery = useQuery({
    queryKey: ["model-catalog", "models"],
    queryFn: () => toolsApi.getCatalogModels(),
  });
  const accessQuery = useQuery({
    queryKey: ["model-catalog", "access-paths"],
    queryFn: () => toolsApi.getModelAccessPaths(),
  });
  const endpointsQuery = useQuery({
    queryKey: ["model-catalog", "endpoints"],
    queryFn: () => toolsApi.getModelEndpoints(),
  });
  const botsQuery = useQuery({
    queryKey: ["bot-profiles", "model-usage"],
    queryFn: () => toolsApi.getAllBotProfiles(),
  });

  const models = modelsQuery.data?.models ?? EMPTY_MODELS;
  const accessPaths = accessQuery.data?.access_paths ?? EMPTY_ACCESS_PATHS;
  const endpoints = useMemo(() => (endpointsQuery.data?.endpoints ?? EMPTY_ENDPOINTS).map(endpoint => ({
    ...endpoint, accountLabel: claudeAccountLabel(endpoint.access_path_key, accounts),
  })), [endpointsQuery.data, accounts]);
  // An outside-agent identity with no model never runs, so it isn't listed (TASK-3185).
  const bots = useMemo(() => (botsQuery.data?.profiles ?? []).filter((bot) =>
    bot.endpoint_id != null || !modelOptional({ tags: bot.tags ?? [] })), [botsQuery.data]);
  const jobs = useJobModel();
  const move = useBotModelMove(({ tone, text }) => notify[tone](text),
    (bot, to) => jobsLeftBehindNote({ jobs, bot, to, bots, endpoints }));
  const moveJobs = async (endpoint: ModelEndpoint) => {
    try {
      await jobs.save(endpoint);
      notify.success(`Default for background jobs is now ${endpointName(endpoint)}.`);
    } catch (reason) {
      if (!serverErrorAlreadyShown(reason)) notify.error(`Default for background jobs wasn't changed. ${reason instanceof Error ? reason.message : "The save was refused."}`);
    }
  };
  const pending = modelsQuery.isLoading || accessQuery.isLoading || endpointsQuery.isLoading || botsQuery.isLoading;

  const friendlyAccess = (key: string) => {
    const access = accessPaths.find((item) => item.key === key);
    return claudeAccountLabel(key, accounts) ?? (access ? accessPathQualifier(access) : key);
  };

  const providers = useMemo(() => {
    const accessByKey = new Map(accessPaths.map((access) => [access.key, access]));
    const modelByKey = new Map(models.map((model) => [model.key, model]));
    const groups = new Map<string, { models: Map<string, CatalogModel>; endpoints: ModelEndpoint[]; accessPaths: ModelAccessPath[] }>();
    for (const access of accessPaths) {
      const group = groups.get(access.vendor) ?? { models: new Map<string, CatalogModel>(), endpoints: [], accessPaths: [] };
      group.accessPaths.push(access);
      groups.set(access.vendor, group);
    }
    for (const endpoint of endpoints) {
      const model = modelByKey.get(endpoint.model_key);
      const providerKey = accessByKey.get(endpoint.access_path_key)?.vendor;
      if (!model || !providerKey) continue;
      const group = groups.get(providerKey) ?? { models: new Map<string, CatalogModel>(), endpoints: [] as ModelEndpoint[], accessPaths: [] };
      group.models.set(model.key, model);
      group.endpoints.push(endpoint);
      groups.set(providerKey, group);
    }
    for (const model of models) {
      if ([...groups.values()].some((group) => group.models.has(model.key))) continue;
      const group = groups.get(model.vendor) ?? { models: new Map<string, CatalogModel>(), endpoints: [] as ModelEndpoint[], accessPaths: [] };
      group.models.set(model.key, model);
      groups.set(model.vendor, group);
    }
    return prioritizePopulatedProviders([...groups.entries()]
      .map(([key, group]) => ({
        key,
        endpoints: group.endpoints,
        accessPaths: group.accessPaths,
        models: [...group.models.values()].sort((a, b) =>
          (a.display_name || a.key).localeCompare(b.display_name || b.key, undefined, {
            numeric: true,
            sensitivity: "base",
          }),
        ),
      })),
      (a, b) => providerDisplayName(a.key).localeCompare(providerDisplayName(b.key)),
    );
  }, [accessPaths, endpoints, models]);

  const pulls = useOllamaPulls(accessPaths.some(isOllamaAccess));
  const laneLabels = useMemo(() => accessLaneLabels(accessPaths, (key) => claudeAccountLabel(key, accounts)), [accessPaths, accounts]);
  // Configured providers (a model on at least one account) are listed as they
  // are; the rest sit in their own section below for adding or setting up.
  const configuredProviders = providers.filter((provider) => provider.endpoints.length > 0);
  const setupProviders = providers.filter((provider) => provider.endpoints.length === 0);
  const expansionShape = (provider: (typeof providers)[number]) => ({ key: provider.key, models: provider.endpoints });
  const otherAccounts = useMemo(() => unclaimedModelAccounts(providers.map((provider) => provider.key), accounts), [providers, accounts]);
  // A pending browser login reopens its provider once, so the recovered sign-in
  // form isn't hidden in a collapsed group after a reload. Kept apart from the
  // saved choices: only an explicit toggle is persisted.
  const pendingLoginOpened = useRef(new Set<string>());
  const [recoveryOpen, setRecoveryOpen] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const keys = providersWithPendingLogin(
      providers.map((provider) => provider.key),
      (key) => accountsForVendor(key, accounts),
      (id) => readPendingBrowserLogin(id) !== null,
    ).filter((key) => !pendingLoginOpened.current.has(key));
    if (!keys.length) return;
    keys.forEach((key) => pendingLoginOpened.current.add(key));
    setRecoveryOpen((current) => new Set([...current, ...keys]));
  }, [providers, accounts]);
  const toggleProvider = (provider: (typeof providers)[number]) => {
    const wasOpen = recoveryOpen.has(provider.key) || isProviderExpanded(expansionShape(provider), providerExpansion);
    if (recoveryOpen.has(provider.key)) {
      setRecoveryOpen((current) => new Set([...current].filter((key) => key !== provider.key)));
    }
    setProviderExpansion((current) => ({ ...current, [provider.key]: !wasOpen }));
  };

  const refresh = () => qc.invalidateQueries({ queryKey: ["model-catalog"] });
  const mutation = useMutation({
    mutationFn: async ({ action }: CatalogAction) => action(),
    onSuccess: (_, { successMessage }) => {
      notify.success(successMessage ?? "Model settings saved.");
      void refresh();
    },
    onError: (error) => notifyRequestFailure(error, "Could not save model settings."),
  });

  const removeRoute = (route: ModelEndpoint) => confirmDelete(
    `route ${route.model_key} · ${friendlyAccess(route.access_path_key)} (the model definition is kept)`,
    () => toolsApi.deleteModelEndpoint(route.id), mutation,
  );
  // The options dialog is the confirmation; it refuses while bots run there.
  const removeFromLane = ({ lane, row }: { lane: AccessLane; row: AccessLane["rows"][number] }) => mutation.mutate({
    action: () => toolsApi.deleteModelEndpoint(row.route.id),
    successMessage: `${row.model.display_name || row.model.key} removed from ${lane.label}.`,
  }, { onSuccess: () => setManaging(null) });
  const openAdd = (provider?: string, accessKey?: string, model?: SuggestedModel) => { setAddProvider(provider); setAddAccessKey(accessKey); setAddModel(model); setAddOpen(true); };

  const laneOf = (route: ModelEndpoint | undefined) => {
    const access = route && accessPaths.find((item) => item.key === route.access_path_key);
    return access ? { access, label: laneLabels.get(access.key) ?? access.key, kindText: accessLaneKindText(access) } : null;
  };
  /** Said after a move onto pay-per-use access from something that isn't. */
  const billingNote = (bot: MovableBot, endpointId: number) => {
    const fromLane = laneOf(endpoints.find((route) => route.id === bot.endpoint_id));
    const toLane = laneOf(endpoints.find((route) => route.id === endpointId));
    const toKind = toLane ? accessLaneKind(toLane.access) : null;
    if (!toLane || !(toKind === "metered" || toKind === "api-key")) return undefined;
    const fromKind = fromLane ? accessLaneKind(fromLane.access) : null;
    if (fromKind === "subscription") return `${providerDisplayName(toLane.access.vendor)} will bill API usage separately from your subscription.`;
    return fromKind === toKind ? undefined : `${providerDisplayName(toLane.access.vendor)} bills this API key per use.`;
  };
  // A drop names one exact route and moves straight away; the notice names where it went.
  const requestDrop = (bot: MovableBot, target: BotDropTarget) => {
    const label = dropTargetLabel(target, models, endpoints, laneLabels);
    if (target.endpointId != null && target.endpointId === bot.endpoint_id) {
      // Two "Who runs what" rows can differ only in the program the bots run in, which a drop doesn't change.
      const harness = harnessName(bot);
      if (target.harness && target.harness !== harness) notify.info(`${bot.name} already runs ${label}, through ${harness}. A drop doesn't switch it to ${target.harness}.`);
      return;
    }
    const note = target.endpointId == null ? undefined : billingNote(bot, target.endpointId);
    void move.dropOnModel(bot, target, label, note);
  };

  const editCombined = (model: CatalogModel, routes: ModelEndpoint[]) => {
    const primary = routes[0];
    const serving = primary?.serving_config ?? {};
    const pricing = primary?.pricing ?? {};
    setCombinedRoutes(routes);
    const form = {
      model_key: model.key,
      vendor: primary?.access_vendor || model.vendor,
      display_name: model.display_name,
      description: model.description ?? "",
      upstream_model_id: primary?.upstream_model_id ?? "",
      repo_id: String(serving.repo_id ?? ""),
      filename: String(serving.filename ?? ""),
      context_window: String(model.default_context_window),
      compact_threshold: model.compact_threshold != null ? String(model.compact_threshold) : "",
      pricing_threshold: model.pricing_threshold != null ? String(model.pricing_threshold) : "",
      default_tool_support: model.default_tool_support ?? "",
      tool_support: primary?.tool_support_override ?? model.default_tool_support ?? "",
      price_in: pricing.input != null ? String(pricing.input) : "",
      price_out: pricing.output != null ? String(pricing.output) : "",
      price_cache_read: pricing.cache_read != null ? String(pricing.cache_read) : "",
      price_cache_write: pricing.cache_write != null ? String(pricing.cache_write) : "",
    };
    setCombinedForm(form);
    setCombinedInitial(form);
    setCombinedEditorOpen(true);
  };
  const editAccess = (access: ModelAccessPath) => {
    setAccessForm({
      key: access.key,
      vendor: access.vendor,
      protocol: access.protocol,
      base_url: access.base_url ?? "",
      auth_mechanism: access.auth_mechanism,
      engine_kind: access.engine_kind ?? "",
      system_prompt_overrides: { ...(access.system_prompt_overrides ?? {}) },
      claude_proxy_system_prompt: access.system_prompt_overrides?.["claude-proxy"] ?? "",
    });
    setAccessEditorOpen(true);
  };
  const editEndpoint = (endpoint: ModelEndpoint) => {
    setSetupProvider(accessPaths.find((access) => access.key === endpoint.access_path_key)?.vendor ?? null);
    setEndpointForm({
      endpoint_id: endpoint.id,
      model_key: endpoint.model_key,
      access_key: endpoint.access_path_key,
      upstream_model_id: endpoint.upstream_model_id ?? "",
      context_window_override: endpoint.context_window_override ? String(endpoint.context_window_override) : "",
      tool_support_override: endpoint.tool_support_override ?? "",
      serving_config: JSON.stringify(endpoint.serving_config ?? {}, null, 2),
      pricing: endpoint.pricing ? JSON.stringify(endpoint.pricing, null, 2) : "",
      legacy_type: endpoint.legacy_type ?? "",
    });
    setSetupOpen(true);
  };

  const saveModel = () => {
    validationError("model");
    const key = modelForm.key.trim();
    if (!key || !modelForm.vendor.trim()) return validationError("model", "Model key and provider are required.");
    const contextWindow = parseContextWindow(modelForm.default_context_window);
    if (contextWindow === null) return validationError("model", "Context window must be a positive whole number of tokens.");
    const compactThreshold = parseCompactThreshold(modelForm.compact_threshold);
    if (compactThreshold === undefined) return validationError("model", COMPACT_THRESHOLD_ERROR);
    const pricingThreshold = parsePricingThreshold(modelForm.pricing_threshold);
    if (pricingThreshold === undefined) return validationError("model", PRICING_THRESHOLD_ERROR);
    mutation.mutate({ action: () => toolsApi.putCatalogModel(key, {
      vendor: modelForm.vendor.trim(),
      display_name: modelForm.display_name.trim() || key,
      description: modelForm.description.trim() || null,
      default_context_window: contextWindow,
      compact_threshold: compactThreshold,
      pricing_threshold: pricingThreshold,
      default_tool_support: modelForm.default_tool_support.trim() || null,
    }) }, { onSuccess: () => setModelForm(EMPTY_MODEL) });
  };
  const saveAccess = () => {
    validationError("access");
    const key = accessForm.key.trim() || accessKeyFor(accessForm);
    if (!key || !accessForm.vendor.trim()) return validationError("access", "Connection key and provider are required.");
    const systemPromptOverrides = { ...accessForm.system_prompt_overrides };
    const claudeProxyPrompt = accessForm.claude_proxy_system_prompt.trim();
    if (claudeProxyPrompt) systemPromptOverrides["claude-proxy"] = claudeProxyPrompt;
    else delete systemPromptOverrides["claude-proxy"];
    mutation.mutate({ action: () => toolsApi.putModelAccessPath(key, {
      vendor: accessForm.vendor.trim(),
      protocol: accessForm.protocol,
      base_url: accessForm.base_url.trim() || null,
      auth_mechanism: accessForm.auth_mechanism.trim(),
      engine_kind: accessForm.engine_kind.trim() || null,
      system_prompt_overrides: systemPromptOverrides,
    }) }, { onSuccess: () => { setAccessForm(EMPTY_ACCESS); setAccessEditorOpen(false); } });
  };
  const saveEndpoint = () => {
    validationError("endpoint");
    if (!endpointForm.model_key || !endpointForm.access_key) return validationError("endpoint", "Choose a model and provider setup.");
    try {
      const serving = JSON.parse(endpointForm.serving_config || "{}");
      const pricing = endpointForm.pricing ? JSON.parse(endpointForm.pricing) : null;
      mutation.mutate({ action: () => toolsApi.putModelEndpoint(endpointForm.model_key, endpointForm.access_key, {
        endpoint_id: endpointForm.endpoint_id,
        upstream_model_id: endpointForm.upstream_model_id.trim() || null,
        serving_config: serving,
        pricing,
        context_window_override: endpointForm.context_window_override ? Number(endpointForm.context_window_override) : null,
        tool_support_override: endpointForm.tool_support_override.trim() || null,
        legacy_type: endpointForm.legacy_type.trim() || null,
      }) }, { onSuccess: () => { setEndpointForm(EMPTY_ENDPOINT); setSetupOpen(false); } });
    } catch {
      validationError("endpoint", "Advanced configuration must contain valid JSON.");
    }
  };

  const saveCombined = () => {
    validationError("combined");
    const contextWindow = parseContextWindow(combinedForm.context_window);
    if (contextWindow === null) {
      validationError("combined", "Context window must be a positive whole number of tokens.");
      return;
    }
    const compactThreshold = parseCompactThreshold(combinedForm.compact_threshold);
    if (compactThreshold === undefined) {
      validationError("combined", COMPACT_THRESHOLD_ERROR);
      return;
    }
    const pricingThreshold = parsePricingThreshold(combinedForm.pricing_threshold);
    if (pricingThreshold === undefined) {
      validationError("combined", PRICING_THRESHOLD_ERROR);
      return;
    }
    const parsed = parseCombinedPricing(combinedForm);
    if ("error" in parsed) {
      validationError("combined", parsed.error);
      return;
    }
    mutation.mutate({ action: async () => {
      await toolsApi.putCatalogModel(combinedForm.model_key, {
        vendor: combinedRoutes[0]?.model_vendor || combinedForm.vendor,
        display_name: combinedForm.display_name.trim() || combinedForm.model_key,
        description: combinedForm.description.trim() || null,
        default_context_window: contextWindow,
        compact_threshold: compactThreshold,
        pricing_threshold: pricingThreshold,
        default_tool_support: combinedForm.default_tool_support || null,
      });
      await Promise.all(combinedRoutes.map((route) =>
        toolsApi.putModelEndpoint(route.model_key, route.access_path_key, combinedRoutePayload(route, combinedForm, combinedInitial, parsed.pricing))));
    } }, { onSuccess: () => {
      setCombinedEditorOpen(false);
      setCombinedRoutes([]);
      setCombinedForm(EMPTY_COMBINED);
    } });
  };

  const deleteCatalogModel = (model: CatalogModel) => {
    const routeIds = new Set(endpoints.filter((endpoint) => endpoint.model_key === model.key).map((endpoint) => endpoint.id));
    const assigned = bots.filter((bot) => bot.endpoint_id != null && routeIds.has(bot.endpoint_id));
    if (assigned.length) {
      notify.error(`${model.display_name || model.key} is used by ${assigned.map((bot) => bot.name).join(", ")}. Change those bots first.`);
      return;
    }
    const routeCount = routeIds.size;
    if (window.confirm(`Delete ${model.display_name || model.key}?${routeCount ? ` This also removes ${routeCount} runtime ${routeCount === 1 ? "route" : "routes"}.` : ""}`)) {
      mutation.mutate({ action: async () => {
        const result = await toolsApi.deleteCatalogModel(model.key);
        const refreshed = await toolsApi.getCatalogModels();
        if (refreshed.models.some((item) => item.key === model.key)) {
          throw new Error(`${model.display_name || model.key} was restored by the compatibility catalog and was not deleted.`);
        }
        qc.setQueryData(["model-catalog", "models"], refreshed);
        return result;
      },
        successMessage: `${model.display_name || model.key} deleted.`,
      });
    }
  };

  return (
    <div className="space-y-4 pb-8">
      {pending ? (
        <div className="flex min-h-40 items-center justify-center gap-2 rounded-2xl border border-white/[0.08] bg-white/[0.025] text-body text-white/40">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading models…
        </div>
      ) : (<BotModelDragProvider bots={bots} onDrop={requestDrop}>
        <section aria-labelledby="bot-map-heading">
          <div className="mb-2 flex items-end justify-between gap-3 px-1">
            <div className="min-w-0"><h2 id="bot-map-heading" className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">Who runs what</h2><p className="mt-1 text-caption text-white/45">Each bot, its model and how it connects, then what background jobs use. <span className="pointer-coarse:hidden">Drag a bot onto another row or a model below, or click it to pick one.</span><span className="hidden pointer-coarse:inline">Tap a bot to change its model, or hold and drag it onto another row or a model below.</span></p></div>
            <span className="shrink-0 whitespace-nowrap text-caption text-white/30">{bots.length} bots</span>
          </div>
          <BotRouteMap bots={bots} endpoints={endpoints} accessPaths={accessPaths} models={models} accounts={accountConnections ?? undefined} movingSlug={move.movingSlug} onMoveBot={move.openMoveMenu} jobs={jobs} onMoveJobs={(endpoint) => void moveJobs(endpoint)} />
        </section>
        <section aria-labelledby="providers-heading">
          <div className="mb-2 flex items-end justify-between gap-3 px-1">
            <div className="min-w-0"><h2 id="providers-heading" className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">Model library</h2><p className="mt-1 text-caption text-white/45"><span className="pointer-coarse:hidden">Drag a bot onto a model, or click its name to move it.</span><span className="hidden pointer-coarse:inline">Tap a bot to move it, or hold and drag it onto a model.</span></p></div>
            <button type="button" onClick={() => openAdd()} className="inline-flex min-h-10 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-cyan-300/30 bg-cyan-400/12 px-3 text-caption font-medium text-cyan-100 hover:bg-cyan-400/20">
              <Plus className="h-3.5 w-3.5 shrink-0" /> Add model
            </button>
          </div>
          {accountsError ? <div role="alert" className="mb-2 flex items-center gap-2 rounded-lg border border-red-300/20 bg-red-950/30 px-3 py-2 text-caption text-red-200/90">
            <span className="min-w-0 flex-1">{accountConnections ? "Couldn't refresh provider accounts; showing the last loaded state" : "Couldn't load provider accounts, so none are shown"}: {accountsError}</span>
            <button type="button" onClick={() => void refreshAccounts()} disabled={accountsLoading} className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md px-2 text-red-100 hover:bg-white/10 disabled:opacity-50">{accountsLoading ? <Loader2 className="h-3 w-3 animate-spin" /> : null}Retry</button>
          </div> : accountsLoading && !accountConnections ? <div className="mb-2 flex items-center gap-2 px-1 text-caption text-white/40"><Loader2 className="h-3.5 w-3.5 animate-spin" />Loading accounts…</div> : null}
          {[configuredProviders, setupProviders].map((group, groupIndex) => group.length ? <Fragment key={groupIndex}>
            {groupIndex === 1 ? <div className="mb-2 mt-6 px-1"><h2 className="text-caption font-medium uppercase tracking-[0.14em] text-white/35">Add or set up a provider</h2><p className="mt-1 text-caption text-white/45">Providers with no models on an account yet.</p></div> : null}
            {/* Providers with one access pack side by side as far as the width allows, and a row that isn't full stretches its cards to fill it; one with several accesses keeps a full row for its columns. */}
            <div className="flex flex-wrap items-start gap-2">
            {group.map((provider) => {
              const isOpen = recoveryOpen.has(provider.key) || isProviderExpanded(expansionShape(provider), providerExpansion);
              const lanes = buildAccessLanes(provider.accessPaths, provider.endpoints, provider.models, bots, laneLabels, pulls);
              const routed = new Set(provider.endpoints.map((endpoint) => endpoint.model_key));
              const providerAccounts = accountsForVendor(provider.key, accounts);
              return <div key={provider.key} className={clsx("min-w-0 grow", lanes.filter(laneInUse).length > 1 ? "basis-full" : "basis-[22rem]")}><ProviderGroup
                providerKey={provider.key}
                models={provider.models}
                unroutedModels={provider.models.filter((model) => !routed.has(model.key))}
                accessPaths={provider.accessPaths}
                lanes={lanes}
                botCount={lanes.reduce((total, lane) => total + lane.botCount, 0)}
                accounts={providerAccounts}
                accountsStatus={accountsState(providerAccounts)}
                onAccountsChanged={() => void refreshAccounts()}
                open={isOpen}
                accountsOpen={recoveryOpen.has(provider.key)}
                onToggle={() => toggleProvider(provider)}
                onAddSetup={(modelKey) => { setSetupProvider(provider.key); setEndpointForm({ ...EMPTY_ENDPOINT, model_key: modelKey }); setSetupOpen(true); }}
                onAddModel={() => openAdd(provider.key)}
                onAddToLane={(access) => openAdd(access.vendor, access.key)}
                onAddDownloaded={(pull) => openAdd(provider.key, pull.access, { id: pull.model, contextLength: pull.context_length })}
                onManage={(lane, row) => setManaging({ lane, row })}
                onEditModel={editCombined}
                onDeleteModel={deleteCatalogModel}
                movingSlug={move.movingSlug}
                onMoveBot={move.openMoveMenu}
                onProviderSettings={() => {
                  const access = selectProviderAccessPath(provider.accessPaths, provider.endpoints);
                  if (access) editAccess(access);
                  else { setAccessForm({ ...EMPTY_ACCESS, vendor: provider.key }); setAccessEditorOpen(true); }
                }}
              /></div>;
            })}
            </div>
          </Fragment> : null)}
          {!setupProviders.length && otherAccounts.length ? <h2 className="mb-2 mt-6 px-1 text-caption font-medium uppercase tracking-[0.14em] text-white/35">Add or set up a provider</h2> : null}
          {otherAccounts.length ? <details className="group mt-2 rounded-xl border border-white/[0.08] bg-white/[0.025]">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2.5 px-3 text-caption text-[var(--text-secondary)] [&::-webkit-details-marker]:hidden">
              <KeyRound className="h-4 w-4 text-[var(--text-muted)]" />
              <span className="flex-1 font-medium text-[var(--text-primary)]">Other model accounts</span>
              <ChevronDown className="h-4 w-4 transition group-open:rotate-180" />
            </summary>
            <div className="space-y-2 border-t border-[var(--border-default)] p-3 sm:p-4">
              {otherAccounts.map((d) => <ProviderAccountCard key={d.id} descriptor={d} onChanged={() => void refreshAccounts()} />)}
            </div>
          </details> : null}
          <p className="mt-3 px-1 text-caption text-white/35">Provider accounts sit under each provider. Release, GitHub and search accounts are under <Link to="/settings/integrations" className="underline decoration-white/20 underline-offset-2 hover:text-white/60">Settings → Integrations</Link>. <button type="button" onClick={() => { setAccessForm(EMPTY_ACCESS); setAccessEditorOpen(true); }} className="underline decoration-white/20 underline-offset-2 hover:text-white/60">Add a provider</button></p>
        </section>
      </BotModelDragProvider>)}

      <details open={adminOpen} onToggle={(event) => setAdminOpen(event.currentTarget.open)} className="rounded-xl border border-white/[0.08] bg-white/[0.025]">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2.5 px-3 text-caption text-[var(--text-secondary)] [&::-webkit-details-marker]:hidden">
          <ServerCog className="h-4 w-4 text-[var(--text-muted)]" />
          <span className="flex-1"><span className="font-medium text-[var(--text-primary)]">System configuration</span><span className="ml-2 hidden text-caption text-[var(--text-muted)] sm:inline">Raw catalog and provider settings</span></span>
          <ChevronDown className={clsx("h-4 w-4 transition", adminOpen && "rotate-180")} />
        </summary>
        <div className="border-t border-[var(--border-default)] p-3 sm:p-4">
          <div className="tab-menu-track mb-4 grid grid-cols-3 gap-1 rounded-xl p-1">
            {(["models", "access", "endpoints"] as AdminLane[]).map((item) => <button key={item} type="button" onClick={() => setAdminLane(item)} className={clsx("min-h-10 rounded-lg px-2 text-caption font-medium transition", adminLane === item ? "bg-white/8 text-[var(--text-primary)]" : "text-[var(--text-muted)]")}>{item === "access" ? "Provider setup" : item === "endpoints" ? "Routes" : "Models"}</button>)}
          </div>
          {adminLane === "models" ? <AdminGrid title="Model records" editor={<><ValidationError message={validationErrors.model} /><ModelEditor value={modelForm} onChange={(value) => { validationError("model"); setModelForm(value); }} onSave={saveModel} saving={mutation.isPending} /></>} items={models.map((model) => <AdminRow key={model.id} title={model.key} subtitle={`${providerDisplayName(model.vendor)} · ${model.display_name}`} onEdit={() => editCombined(model, endpoints.filter((endpoint) => endpoint.model_key === model.key))} onDelete={() => deleteCatalogModel(model)} />)} /> : null}
          {adminLane === "access" ? <AdminGrid title="Provider setup records" editor={<><ValidationError message={validationErrors.access} /><AccessEditor value={accessForm} onChange={(value) => { validationError("access"); setAccessForm(value); }} onSave={saveAccess} saving={mutation.isPending} /></>} items={accessPaths.map((access) => <AdminRow key={access.id} title={access.key} subtitle={`${access.protocol} · ${access.auth_mechanism}`} onEdit={() => editAccess(access)} onDelete={() => confirmDelete(access.key, () => toolsApi.deleteModelAccessPath(access.key), mutation)} />)} /> : null}
          {adminLane === "endpoints" ? <AdminGrid title="Model routes" editor={<p className="text-caption leading-relaxed text-[var(--text-muted)]">Routes are easier to configure from the provider model list above.</p>} items={endpoints.map((endpoint) => <AdminRow key={endpoint.id} title={endpoint.model_key} subtitle={friendlyAccess(endpoint.access_path_key)} onEdit={() => editEndpoint(endpoint)} onDelete={() => removeRoute(endpoint)} />)} /> : null}
        </div>
      </details>

      {move.pickerElement}
      {managing ? <ModelRouteOptions lane={managing.lane} row={managing.row} removing={mutation.isPending}
        onEditModel={() => { const { row } = managing; setManaging(null); editCombined(row.model, endpoints.filter((route) => route.model_key === row.model.key)); }}
        onRouteSettings={() => { const { row } = managing; setManaging(null); editEndpoint(row.route); }}
        onRemove={() => removeFromLane(managing)}
        onClose={() => setManaging(null)} /> : null}
      {setupOpen ? <SetupSheet error={validationErrors.endpoint} providerKey={setupProvider} value={endpointForm} onChange={(value) => { validationError("endpoint"); setEndpointForm(value); }} onSave={saveEndpoint} onClose={() => { validationError("endpoint"); setSetupOpen(false); }} saving={mutation.isPending} models={models} accessPaths={accessPaths} /> : null}
      <AddModelDialog open={addOpen} onClose={() => setAddOpen(false)} suggestedProvider={addProvider} suggestedAccessKey={addAccessKey} suggestedModel={addModel} lockAccess={Boolean(addAccessKey)} lockedAccessLabel={addAccessKey ? laneLabels.get(addAccessKey) : undefined} targetLabel="the model library" onAdded={async () => { await Promise.all([refresh(), qc.invalidateQueries({ queryKey: ["models"] })]); }} />
      {combinedEditorOpen ? <FormSheet title={`Edit ${combinedForm.display_name || combinedForm.model_key}`} description={`${providerDisplayName(combinedForm.vendor)} · ${combinedForm.model_key}`} onClose={() => { validationError("combined"); setCombinedEditorOpen(false); }}><ValidationError message={validationErrors.combined} /><CombinedModelEditor value={combinedForm} onChange={(value) => { validationError("combined"); setCombinedForm(value); }} onSave={saveCombined} saving={mutation.isPending} routes={combinedRoutes} /></FormSheet> : null}
      {accessEditorOpen ? <FormSheet title={accessForm.key ? `Edit ${providerDisplayName(accessForm.vendor)} provider` : "Add provider"} description="Configure the account, API, or local runtime used to reach models." onClose={() => { validationError("access"); setAccessEditorOpen(false); }}><ValidationError message={validationErrors.access} /><AccessEditor value={accessForm} onChange={(value) => { validationError("access"); setAccessForm(value); }} onSave={saveAccess} saving={mutation.isPending} /></FormSheet> : null}
    </div>
  );
}

/** The drop's name in notices: "Opus 5.5", or "Opus 5.5 · Claude account 2" for a route. */
function dropTargetLabel({ modelKey, endpointId }: BotDropTarget, models: CatalogModel[], endpoints: ModelEndpoint[], laneLabels: ReadonlyMap<string, string>): string {
  const model = models.find((item) => item.key === modelKey);
  const name = model?.display_name || modelKey;
  const route = endpointId == null ? undefined : endpoints.find((item) => item.id === endpointId);
  if (!route) return name;
  return `${name} · ${laneLabels.get(route.access_path_key) ?? route.access_path_key}`;
}

/** One status for a provider header: account trouble outranks catalog state. */
function providerStatus(empty: boolean, configured: boolean, accounts: AccountsState): { label: string; dot: string; tone: string; alert: boolean; showLabel?: boolean } {
  if (accounts === "broken") return { label: "Account needs attention", dot: "bg-red-400", tone: "text-red-300/85", alert: true };
  if (accounts === "warning") return { label: "Account expiring", dot: "bg-amber-400", tone: "text-amber-300/85", alert: true };
  if (accounts === "offline") return { label: "Offline", dot: "bg-white/25", tone: "text-white/45", alert: false, showLabel: true };
  if (empty) return accounts === "connected"
    ? { label: "Account connected, no models", dot: "bg-white/30", tone: "", alert: false }
    : { label: "No models", dot: "bg-white/20", tone: "", alert: false };
  if (!configured) return { label: "Not configured", dot: "bg-amber-300", tone: "text-amber-300/85", alert: true };
  return { label: "Configured", dot: "bg-emerald-400", tone: "", alert: false };
}

/**
 * One provider: its accesses as lanes (API key, each subscription account,
 * local engine) holding the models added to them, then shortcuts for accesses
 * with nothing on them yet, catalog models not on any account, and the
 * provider's account upkeep (TASK-3709).
 */
function ProviderGroup({ providerKey, models, unroutedModels, accessPaths, lanes, botCount, accounts, accountsStatus, onAccountsChanged, open, accountsOpen, onToggle, onAddSetup, onAddModel, onAddToLane, onAddDownloaded, onManage, onEditModel, onDeleteModel, onProviderSettings, movingSlug, onMoveBot }: { providerKey: string; models: CatalogModel[]; unroutedModels: CatalogModel[]; accessPaths: ModelAccessPath[]; lanes: AccessLane[]; botCount: number; accounts: ProviderDescriptor[]; accountsStatus: AccountsState; onAccountsChanged: () => void; open: boolean; accountsOpen: boolean; onToggle: () => void; onAddSetup: (modelKey: string) => void; onAddModel: () => void; onAddToLane: (access: ModelAccessPath) => void; onAddDownloaded: (pull: OllamaPull) => void; onManage: (lane: AccessLane, row: AccessLane["rows"][number]) => void; onEditModel: (model: CatalogModel, routes: ModelEndpoint[]) => void; onDeleteModel: (model: CatalogModel) => void; onProviderSettings: () => void; movingSlug: string | null; onMoveBot: (bot: MovableBot) => void }) {
  const usedLanes = lanes.filter(laneInUse);
  const emptyLanes = lanes.filter((lane) => !laneInUse(lane));
  const empty = usedLanes.length === 0;
  const pullCount = (state: OllamaPull["state"]) => lanes.reduce((total, lane) => total + lane.pulls.filter((pull) => pull.state === state).length, 0);
  const modelCount = new Set(usedLanes.flatMap((lane) => lane.rows.map((row) => row.model.key))).size;
  const status = providerStatus(models.length === 0, accessPaths.length > 0, accountsStatus);
  const summary = [
    `${modelCount} ${modelCount === 1 ? "model" : "models"}`,
    `${botCount} ${botCount === 1 ? "bot" : "bots"}`,
    unroutedModels.length ? `${unroutedModels.length} not on an account` : null,
    pullCount("running") ? `${pullCount("running")} downloading` : null,
    pullCount("done") ? `${pullCount("done")} downloaded` : null,
    pullCount("failed") ? `${pullCount("failed")} failed to download` : null,
  ].filter(Boolean).join(" · ");
  return <article className={clsx("@container overflow-hidden rounded-xl border transition", empty ? "bg-transparent" : "bg-white/[0.025]", open ? "border-white/[0.14]" : empty ? "border-white/[0.06]" : "border-white/[0.08]")}>
    <button type="button" onClick={onToggle} aria-expanded={open} className={clsx("flex min-h-14 w-full items-center gap-2.5 px-3 text-left", empty ? "hover:bg-white/[0.025]" : "bg-black/40 hover:bg-black/30")}>
      <span className={clsx("flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border", empty ? "border-transparent text-white/45" : "border-white/10 bg-black/20 text-white/80")}><ProviderIcon provider={providerKey} className="h-4.5 w-4.5" /></span>
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <span className={clsx("shrink-0", empty ? "text-body font-medium text-white/60" : "text-subtitle font-semibold text-white")}>{providerDisplayName(providerKey)}</span>
        <span className="truncate text-caption tabular-nums text-white/45">{summary}</span>
        {status.alert || status.showLabel ? <span className={clsx("ml-auto shrink-0 text-caption", status.tone)}>{status.label}</span> : null}
        <span className={clsx("h-1.5 w-1.5 shrink-0 rounded-full", !(status.alert || status.showLabel) && "ml-auto", status.dot)} title={status.label} aria-label={status.label} />
      </span>
      <ChevronDown className={clsx("h-4 w-4 shrink-0 text-white/30 transition-transform", open && "rotate-180")} />
    </button>
    {open ? <div className="border-t border-white/[0.1]">
      <div className="flex min-h-10 items-center justify-end gap-1.5 border-b border-white/[0.06] px-2">
        <button type="button" onClick={onProviderSettings} className="inline-flex min-h-8 items-center gap-1 rounded-md px-2 text-caption text-white/50 hover:bg-white/[0.06] hover:text-white"><Settings2 className="h-3 w-3" /> Provider setup</button>
        <button type="button" onClick={onAddModel} className="inline-flex min-h-8 items-center gap-1 rounded-md bg-cyan-400/10 px-2 text-caption text-cyan-100 hover:bg-cyan-400/20"><Plus className="h-3 w-3" /> Add model</button>
      </div>
      {usedLanes.length ? <ProviderAccessLanes lanes={usedLanes} movingSlug={movingSlug} onMoveBot={onMoveBot} onAddToLane={onAddToLane} onAddDownloaded={onAddDownloaded} onManage={onManage} /> : null}
      <UnusedAccessShortcuts lanes={emptyLanes} onAddToLane={onAddToLane} />
      {unroutedModels.length ? <div className="border-t border-white/[0.06]">
        <p className="px-3 pt-2.5 text-caption font-medium uppercase tracking-[0.14em] text-white/35">Not on an account yet</p>
        <div className="divide-y divide-white/[0.06]">{unroutedModels.map((model) => {
          const name = model.display_name || model.key;
          return <div key={model.id} title={model.description || undefined} className="flex min-h-12 items-center gap-2 px-3 py-1.5">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-300/75" title="Needs setup" />
            <h3 className="min-w-0 flex-1 truncate text-body font-medium text-white/75">{name}</h3>
            <button type="button" title="Edit model" aria-label={`Edit ${name}`} onClick={() => onEditModel(model, [])} className="inline-flex h-9 w-9 items-center justify-center rounded-md text-white/45 hover:bg-white/[0.07] hover:text-white md:w-auto md:gap-1 md:px-2"><Pencil className="h-3 w-3" /><span className="hidden text-caption md:inline">Edit</span></button>
            <button type="button" title="Put it on an account" aria-label={`Set up ${name}`} onClick={() => onAddSetup(model.key)} className="inline-flex h-9 w-9 items-center justify-center rounded-md bg-cyan-400/10 text-cyan-100 md:w-auto md:gap-1 md:px-2"><Plus className="h-3 w-3" /><span className="hidden text-caption md:inline">Set up</span></button>
            <button type="button" title={`Delete ${name}`} aria-label={`Delete ${name}`} onClick={() => onDeleteModel(model)} className="inline-flex h-9 w-9 items-center justify-center rounded-md text-red-300/50 hover:bg-red-500/10 hover:text-red-200 md:w-auto md:gap-1 md:px-2"><Trash2 className="h-3 w-3" /><span className="hidden text-caption md:inline">Delete</span></button>
          </div>;
        })}</div>
      </div> : null}
      {accounts.length ? <ProviderAccountsDisclosure accounts={accounts} status={accountsStatus} forceOpen={accountsOpen} onChanged={onAccountsChanged} /> : null}
    </div> : null}
  </article>;
}

/** Account upkeep (reconnect, balance, renewal) stays one tap away under the
 *  models, collapsed unless an account needs attention (TASK-2594). */
function ProviderAccountsDisclosure({ accounts, status, forceOpen, onChanged }: { accounts: ProviderDescriptor[]; status: AccountsState; forceOpen: boolean; onChanged: () => void }) {
  const alert = status === "broken" || status === "warning";
  // A pending browser sign-in reopens its provider after a reload; open the
  // accounts too so the recovered form isn't hidden.
  return <details open={alert || forceOpen || undefined} className="group border-t border-white/[0.06]">
    <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 text-caption text-white/50 hover:text-white/75 [&::-webkit-details-marker]:hidden">
      <KeyRound className="h-3.5 w-3.5 shrink-0" />
      <span className="flex-1">{accounts.length === 1 ? "Account" : `Accounts (${accounts.length})`}{alert ? <span className={clsx("ml-2", status === "broken" ? "text-red-300/85" : "text-amber-300/85")}>{status === "broken" ? "needs attention" : "expiring"}</span> : null}</span>
      <ChevronDown className="h-4 w-4 transition group-open:rotate-180" />
    </summary>
    <div className="space-y-2 px-3 pb-3">{accounts.map((d) => <ProviderAccountCard key={d.id} descriptor={d} onChanged={onChanged} />)}</div>
  </details>;
}

function SetupSheet({ error, providerKey, value, onChange, onSave, onClose, saving, models, accessPaths }: { error?: string; providerKey: string | null; value: typeof EMPTY_ENDPOINT; onChange: (v: typeof EMPTY_ENDPOINT) => void; onSave: () => void; onClose: () => void; saving: boolean; models: CatalogModel[]; accessPaths: ModelAccessPath[] }) {
  const model = models.find((item) => item.key === value.model_key);
  const matchingAccess = accessPaths.filter((access) => !providerKey || access.vendor === providerKey);
  // Shared shell: full screen with safe areas on phones, right-side drawer on desktop.
  // z-[100] keeps the previous layer, below shared notifications and Select menus.
  return <PopupShell label="Model settings" onClose={onClose} closeDisabled={saving} presentation="drawer" zClassName="z-[100]" overlayClassName="bg-black/65 backdrop-blur-sm" panelClassName="bg-slate-950 sm:w-[28rem]">
    <div className="shrink-0 border-b border-white/[0.06] p-4 sm:p-6 sm:pb-4">
      <div className="flex items-start gap-3"><div className="min-w-0 flex-1"><p className="text-caption font-semibold uppercase tracking-[.16em] text-emerald-300/70">{providerKey ? providerDisplayName(providerKey) : "Model"}</p><h2 className="mt-1 truncate text-subtitle font-semibold text-[var(--text-primary)]">{model?.display_name || "Set up a model"}</h2><p className="mt-1 text-caption text-[var(--text-muted)]">Choose how BawtHub should reach this model.</p></div><Button variant="icon" onClick={onClose} disabled={saving} aria-label="Close"><X className="h-4 w-4" /></Button></div>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:px-6">
      <ValidationError message={error} />
      <div className="space-y-4"><Field label="Model"><Select value={value.model_key} onChange={(model_key) => onChange({ ...value, model_key, access_key: "" })} disabled={Boolean(value.endpoint_id)} options={models.map((item) => ({ value: item.key, label: `${providerDisplayName(item.vendor)} · ${item.display_name || item.key}` }))} /></Field><Field label="Provider setup"><Select value={value.access_key} onChange={(access_key) => onChange({ ...value, access_key })} disabled={Boolean(value.endpoint_id)} options={matchingAccess.map((access) => ({ value: access.key, label: accessPathQualifier(access) }))} /></Field><Field label="Provider model name"><Input value={value.upstream_model_id} onChange={(event) => onChange({ ...value, upstream_model_id: event.target.value })} placeholder="Usually filled in automatically" /></Field><details className="rounded-xl border border-white/[0.08] bg-black/10 p-3"><summary className="cursor-pointer text-caption font-medium text-[var(--text-secondary)]">Advanced overrides</summary><div className="mt-4 space-y-3"><div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Field label="Context window"><Input type="number" value={value.context_window_override} onChange={(event) => onChange({ ...value, context_window_override: event.target.value })} /></Field><Field label="Tool support"><Select value={value.tool_support_override} onChange={(tool_support_override) => onChange({ ...value, tool_support_override })} options={TOOL_SUPPORT_OPTIONS} /></Field></div><Field label="Serving config"><Textarea className="font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace]" minRows={4} value={value.serving_config} onChange={(event) => onChange({ ...value, serving_config: event.target.value })} /></Field><Field label="Pricing"><Textarea className="font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace]" minRows={3} value={value.pricing} onChange={(event) => onChange({ ...value, pricing: event.target.value })} /></Field></div></details></div>
    </div>
    <div className="flex shrink-0 gap-2 border-t border-white/[0.06] p-4 sm:px-6"><Button className="flex-1" variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button><Button className="flex-[2]" variant="primary" onClick={onSave} loading={saving}>Save settings</Button></div>
  </PopupShell>;
}


function ValidationError({ message }: { message?: string }) {
  return message ? <p role="alert" className="mb-3 rounded-lg border border-red-300/20 bg-red-950/30 px-3 py-2 text-caption text-red-200">{message}</p> : null;
}
function AdminGrid({ title, editor, items }: { title: string; editor: React.ReactNode; items: React.ReactNode[] }) { return <div className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(280px,.7fr)]"><section><h3 className="mb-2 text-caption font-semibold uppercase tracking-wide text-[var(--text-muted)]">{title}</h3><div className="space-y-2">{items}</div></section><aside className="h-fit rounded-xl border border-white/[0.08] bg-black/10 p-3">{editor}</aside></div>; }
function AdminRow({ title, subtitle, onEdit, onDelete }: { title: string; subtitle: string; onEdit: () => void; onDelete: () => void }) { return <div className="flex min-w-0 items-center gap-2 rounded-xl border border-[var(--border-default)] bg-[var(--surface-3)]/60 p-2.5"><div className="min-w-0 flex-1"><code className="block truncate text-caption text-[var(--text-primary)]">{title}</code><p className="mt-0.5 truncate text-caption text-[var(--text-muted)]">{subtitle}</p></div><Button variant="icon" size="sm" onClick={onEdit}><Pencil className="h-3.5 w-3.5" /></Button><Button variant="icon" size="sm" onClick={onDelete}><Trash2 className="h-3.5 w-3.5" /></Button></div>; }
function EditorShell({ title, onSave, saving, children }: { title: string; onSave: () => void; saving: boolean; children: React.ReactNode }) { return <div><div className="mb-3 flex items-center gap-2"><Plus className="h-4 w-4 text-emerald-300" /><h3 className="text-body font-semibold text-[var(--text-primary)]">{title}</h3></div><div className="space-y-3">{children}</div><Button className="mt-4 w-full" variant="primary" onClick={onSave} loading={saving}>Save</Button></div>; }
function Field({ label, children }: { label: string; children: React.ReactNode }) { return <label className="grid gap-1 text-caption uppercase tracking-[0.12em] text-[var(--text-muted)]">{label}{children}</label>; }
const COMPACT_THRESHOLD_ERROR = "Compact threshold must be blank (global default) or a whole number from 100,000 to 1,000,000.";
function CompactThresholdField({ value, onChange }: { value: string; onChange: (value: string) => void }) { return <Field label="Compact threshold"><Input type="number" value={value} onChange={(event) => onChange(event.target.value)} placeholder="Global default" /></Field>; }
const PRICING_THRESHOLD_ERROR = "Long-context price threshold must be blank (200,000 default), 0 (no warning) or a whole number of tokens.";
/** Input tokens at which the provider bills its long-context rate (can reprice the whole request); only drives a usage warning. */
function PricingThresholdField({ value, onChange }: { value: string; onChange: (value: string) => void }) { return <Field label="Long-context price from (tokens)"><Input type="number" value={value} onChange={(event) => onChange(event.target.value)} placeholder="200,000 (0 = off)" /></Field>; }
function ReadOnlyValue({ label, value }: { label: string; value: string }) { return <div><p className="text-caption uppercase tracking-[0.12em] text-[var(--text-muted)]">{label}</p><code className="mt-1 block truncate rounded-lg border border-white/[0.07] bg-black/15 px-2.5 py-2 text-caption text-white/45">{value}</code></div>; }
function CombinedModelEditor({ value, onChange, onSave, saving, routes }: { value: typeof EMPTY_COMBINED; onChange: (value: typeof EMPTY_COMBINED) => void; onSave: () => void; saving: boolean; routes: ModelEndpoint[] }) {
  const isLocal = routes.some((route) => isLocalAccess({ key: route.access_path_key, engine_kind: route.engine_kind }));
  const supportsDirectTools = routes.some((route) => route.protocol === "chat-completions");
  return <div className="space-y-4">
    {routes.length > 1 ? <p className="rounded-lg border border-white/[0.07] bg-white/[0.025] px-2.5 py-2 text-caption text-white/40">Changes apply to all {routes.length} {providerDisplayName(value.vendor)} runtimes for this model.</p> : null}
    <Field label="Display name"><Input value={value.display_name} onChange={(event) => onChange({ ...value, display_name: event.target.value })} /></Field>
    <Field label="Description"><Textarea autoGrow minRows={2} value={value.description} onChange={(event) => onChange({ ...value, description: event.target.value })} /></Field>
    {routes.length ? <div className="border-t border-white/[0.08] pt-4">
      <p className="mb-3 text-caption font-medium uppercase tracking-[0.14em] text-white/30">Runtime</p>
      <div className="space-y-3">
        {routes.some(isGgufRoute) ? <div className="grid gap-3"><Field label="Hugging Face repo"><Input value={value.repo_id} onChange={(event) => onChange({ ...value, repo_id: event.target.value })} /></Field><Field label="GGUF filename"><Input value={value.filename} onChange={(event) => onChange({ ...value, filename: event.target.value })} /></Field></div> : <Field label="Provider model ID"><Input value={value.upstream_model_id} onChange={(event) => onChange({ ...value, upstream_model_id: event.target.value })} /></Field>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Context window"><Input type="number" value={value.context_window} onChange={(event) => onChange({ ...value, context_window: event.target.value })} placeholder="Provider default" /></Field>
          <CompactThresholdField value={value.compact_threshold} onChange={(compact_threshold) => onChange({ ...value, compact_threshold })} />
          <PricingThresholdField value={value.pricing_threshold} onChange={(pricing_threshold) => onChange({ ...value, pricing_threshold })} />
        </div>
        {supportsDirectTools ? <Field label="Tool calling"><Select value={value.tool_support} onChange={(tool_support) => onChange({ ...value, tool_support })} options={TOOL_SUPPORT_OPTIONS} /></Field> : null}
      </div>
    </div> : null}
    {routes.length && !isLocal ? <details className="rounded-lg border border-white/[0.07] bg-white/[0.02] p-2.5"><summary className="cursor-pointer text-caption text-white/40">Pricing for cost estimates</summary><div className="mt-3 grid grid-cols-2 gap-2"><Field label="Input / 1M"><Input inputMode="decimal" value={value.price_in} onChange={(event) => onChange({ ...value, price_in: event.target.value })} /></Field><Field label="Output / 1M"><Input inputMode="decimal" value={value.price_out} onChange={(event) => onChange({ ...value, price_out: event.target.value })} /></Field><Field label="Cache read / 1M"><Input inputMode="decimal" value={value.price_cache_read} onChange={(event) => onChange({ ...value, price_cache_read: event.target.value })} /></Field><Field label="Cache write / 1M"><Input inputMode="decimal" value={value.price_cache_write} onChange={(event) => onChange({ ...value, price_cache_write: event.target.value })} /></Field></div></details> : null}
    <Button className="w-full" variant="primary" onClick={onSave} loading={saving}>Save changes</Button>
  </div>;
}
function ModelEditor({ value, onChange, onSave, saving }: { value: typeof EMPTY_MODEL; onChange: (v: typeof EMPTY_MODEL) => void; onSave: () => void; saving: boolean }) { return <EditorShell title={value.key ? `Edit ${value.display_name || value.key}` : "Add model"} onSave={onSave} saving={saving}>{value.key ? <ReadOnlyValue label="Catalog ID" value={value.key} /> : null}<div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Field label="Provider"><Select value={value.vendor} onChange={(vendor) => onChange({ ...value, vendor })} options={withCurrentOption(PROVIDER_OPTIONS, value.vendor)} /></Field><Field label="Context window"><Input type="number" value={value.default_context_window} onChange={(event) => onChange({ ...value, default_context_window: event.target.value })} placeholder="Provider default" /></Field><CompactThresholdField value={value.compact_threshold} onChange={(compact_threshold) => onChange({ ...value, compact_threshold })} /><PricingThresholdField value={value.pricing_threshold} onChange={(pricing_threshold) => onChange({ ...value, pricing_threshold })} /></div><Field label="Display name"><Input value={value.display_name} onChange={(event) => onChange({ ...value, display_name: event.target.value })} /></Field><Field label="Tool support"><Select value={value.default_tool_support} onChange={(default_tool_support) => onChange({ ...value, default_tool_support })} options={TOOL_SUPPORT_OPTIONS} /></Field><Field label="Description"><Textarea autoGrow minRows={2} value={value.description} onChange={(event) => onChange({ ...value, description: event.target.value })} /></Field></EditorShell>; }
function AccessEditor({ value, onChange, onSave, saving }: { value: typeof EMPTY_ACCESS; onChange: (v: typeof EMPTY_ACCESS) => void; onSave: () => void; saving: boolean }) {
  const recordKey = value.key || accessKeyFor(value);
  return <EditorShell title={value.key ? `Edit ${providerDisplayName(value.vendor)} setup` : "Add provider setup"} onSave={onSave} saving={saving}>
    <ReadOnlyValue label="Setup ID" value={recordKey || "Generated after choosing options"} />
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Field label="Provider"><Select value={value.vendor} onChange={(vendor) => onChange({ ...value, vendor })} options={withCurrentOption(PROVIDER_OPTIONS, value.vendor)} /></Field><Field label="Use with"><Select<ModelAccessPath["protocol"]> value={value.protocol} onChange={(protocol) => onChange({ ...value, protocol })} options={PROTOCOL_OPTIONS} /></Field></div>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Field label="Authentication"><Select value={value.auth_mechanism} onChange={(auth_mechanism) => onChange({ ...value, auth_mechanism })} options={withCurrentOption(AUTH_OPTIONS, value.auth_mechanism)} /></Field><Field label="Runtime"><Select value={value.engine_kind} onChange={(engine_kind) => onChange({ ...value, engine_kind })} options={withCurrentOption(ENGINE_OPTIONS, value.engine_kind)} /></Field></div>
    <Field label="Provider URL"><Input value={value.base_url} onChange={(event) => onChange({ ...value, base_url: event.target.value })} placeholder="Use the provider default" /></Field>
    <details className="rounded-xl border border-white/[0.08] bg-black/10 p-3">
      <summary className="min-h-11 cursor-pointer py-3 text-caption font-medium text-[var(--text-secondary)]">Advanced provider instructions</summary>
      <div className="space-y-2 pb-1 pt-2">
        <Field label="Claude Code system message"><Textarea autoGrow minRows={5} value={value.claude_proxy_system_prompt} onChange={(event) => onChange({ ...value, claude_proxy_system_prompt: event.target.value })} placeholder="Instructions required when this provider runs through Claude Code" /></Field>
        <p className="text-caption leading-relaxed text-white/50">Applies to every model using this provider setup through Claude Code proxy. Native Codex is unaffected.</p>
      </div>
    </details>
    {adaptersForVendor(value.vendor).length > 0 ? <div className="pt-1"><p className="mb-2 text-caption uppercase tracking-[0.12em] text-[var(--text-muted)]">Account connection</p><ProviderAccountsPanel vendor={value.vendor} /></div> : null}
  </EditorShell>;
}
function withCurrentOption(options: Array<{ value: string; label: string }>, current: string) { return current && !options.some((option) => option.value === current) ? [...options, { value: current, label: current }] : options; }
function accessKeyFor(value: typeof EMPTY_ACCESS): string { const vendor = value.vendor.trim().toLowerCase(); if (!vendor) return ""; if (vendor === "local") return `local-${value.engine_kind || "runtime"}`; if (vendor === "xai") return value.protocol === "responses" ? "xai-responses" : "xai-chat"; if (vendor === "zai" && value.protocol === "anthropic-messages") return "zai-anthropic"; return `${vendor}-${value.auth_mechanism || "access"}`; }
function confirmDelete(label: string, action: () => Promise<unknown>, mutation: { mutate: (action: CatalogAction) => void }) { if (window.confirm(`Delete ${label}? In-use records cannot be deleted.`)) mutation.mutate({ action, successMessage: `${label} deleted.` }); }
