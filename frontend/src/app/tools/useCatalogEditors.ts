import { combinedRoutePayload, parseCombinedPricing } from "./modelCatalogCombined";
import { useState } from "react";
import {
  toolsApi,
  type CatalogModel,
  type ModelAccessPath,
  type ModelEndpoint,
} from "@/app/tools/api";
import { parseCompactThreshold, parseContextWindow, parsePricingThreshold } from "@/app/tools/modelCatalogValidation";
import { accessKeyFor, COMPACT_THRESHOLD_ERROR, PRICING_THRESHOLD_ERROR, EMPTY_ACCESS, EMPTY_COMBINED, EMPTY_ENDPOINT, EMPTY_MODEL } from "./modelCatalogForms";
import { type CatalogMutation } from "./useCatalogMutation";

type EditorKind = "model" | "access" | "endpoint" | "combined";

/** The page's four edit forms (model record, provider setup, route, and model with its routes): opening, checking and saving. */
export function useCatalogEditors(accessPaths: ModelAccessPath[], mutation: CatalogMutation) {
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupProvider, setSetupProvider] = useState<string | null>(null);
  const [combinedEditorOpen, setCombinedEditorOpen] = useState(false);
  const [accessEditorOpen, setAccessEditorOpen] = useState(false);
  const [validationErrors, setValidationErrors] = useState<Partial<Record<EditorKind, string>>>({});
  const validationError = (editor: EditorKind, message?: string) =>
    setValidationErrors((current) => ({ ...current, [editor]: message }));
  const [modelForm, setModelForm] = useState(EMPTY_MODEL);
  const [accessForm, setAccessForm] = useState(EMPTY_ACCESS);
  const [endpointForm, setEndpointForm] = useState(EMPTY_ENDPOINT);
  const [combinedForm, setCombinedForm] = useState(EMPTY_COMBINED);
  const [combinedRoutes, setCombinedRoutes] = useState<ModelEndpoint[]>([]);
  const [combinedInitial, setCombinedInitial] = useState(EMPTY_COMBINED);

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

  /** A new provider setup, for one provider when it is known. */
  const newAccess = (vendor = "") => { setAccessForm({ ...EMPTY_ACCESS, vendor }); setAccessEditorOpen(true); };
  /** Puts a model on one of a provider's accounts. */
  const newEndpoint = (vendor: string, modelKey: string) => {
    setSetupProvider(vendor);
    setEndpointForm({ ...EMPTY_ENDPOINT, model_key: modelKey });
    setSetupOpen(true);
  };

  /** One form as an editor needs it; an edit clears the form's error. */
  const form = <T,>(kind: EditorKind, value: T, set: (value: T) => void, onSave: () => void) => ({
    value, error: validationErrors[kind], onSave, saving: mutation.isPending,
    onChange: (next: T) => { validationError(kind); set(next); },
  });

  return {
    model: form("model", modelForm, setModelForm, saveModel),
    access: {
      ...form("access", accessForm, setAccessForm, saveAccess), open: accessEditorOpen,
      close: () => { validationError("access"); setAccessEditorOpen(false); },
    },
    endpoint: {
      ...form("endpoint", endpointForm, setEndpointForm, saveEndpoint), open: setupOpen, provider: setupProvider,
      close: () => { validationError("endpoint"); setSetupOpen(false); },
    },
    combined: {
      ...form("combined", combinedForm, setCombinedForm, saveCombined), open: combinedEditorOpen, routes: combinedRoutes,
      close: () => { validationError("combined"); setCombinedEditorOpen(false); },
    },
    editCombined, editAccess, editEndpoint, newAccess, newEndpoint,
  };
}

export type CatalogEditors = ReturnType<typeof useCatalogEditors>;
