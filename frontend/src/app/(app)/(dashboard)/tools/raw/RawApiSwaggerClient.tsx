"use client";

import { useMemo, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronRight, CircleSlash2, Copy, Check, Loader2, Maximize2, Play, Search } from "lucide-react";
import ToolResultViewer from "@/app/tools/ToolResultViewer";
import RawResultFullscreenModal from "./RawResultFullscreenModal";
import { useToolsContext } from "@/app/tools/useToolsContext";
import { Textarea } from "@/lib/ui";
import { copyToClipboard } from "@/lib/clipboard";

type OpenApiDocument = {
  paths?: Record<string, Record<string, unknown>>;
};

type ParameterLocation = "path" | "query" | "header" | "cookie";
type ParamInputType = "string" | "number" | "boolean";

type OpenApiParameter = {
  name?: string;
  in?: ParameterLocation;
  required?: boolean;
  description?: string;
  schema?: {
    type?: string;
    default?: unknown;
    enum?: unknown[];
  };
  example?: unknown;
};

type OpenApiRequestBody = {
  required?: boolean;
  content?: Record<
    string,
    {
      example?: unknown;
      examples?: Record<string, { value?: unknown }>;
      schema?: {
        type?: string;
        example?: unknown;
        default?: unknown;
      };
    }
  >;
};

type RawOperation = {
  id: string;
  method: string;
  path: string;
  tag: string;
  summary: string;
  description: string;
  parameters: Array<{
    name: string;
    location: ParameterLocation;
    required: boolean;
    description: string;
    inputType: ParamInputType;
    defaultValue: string;
  }>;
  hasJsonBody: boolean;
  bodyRequired: boolean;
  bodyDefault: string;
};

type RawResult = {
  success: boolean;
  status: number;
  data: unknown;
  error?: string;
};

const HTTP_METHODS = ["get", "post", "put", "patch", "delete", "options", "head"] as const;
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

// All requests execute against the local proxy, which rewrites /api/chat/proxy/*
// to the llm-bawt backend. The bare OpenAPI path (e.g. /v1/...) is NOT a real
// frontend route and would fall through to the SPA fallback (index.html).
const PROXY_PREFIX = "/api/chat/proxy";

function toDisplayString(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "";
  }
}

function inferInputType(parameter: OpenApiParameter): ParamInputType {
  const schemaType = parameter.schema?.type;
  if (schemaType === "integer" || schemaType === "number") return "number";
  if (schemaType === "boolean") return "boolean";
  return "string";
}

function resolveParameterDefault(parameter: OpenApiParameter): string {
  if (parameter.example !== undefined) return toDisplayString(parameter.example);
  if (parameter.schema?.default !== undefined) return toDisplayString(parameter.schema.default);
  if (Array.isArray(parameter.schema?.enum) && parameter.schema?.enum?.[0] !== undefined) {
    return toDisplayString(parameter.schema.enum[0]);
  }
  return "";
}

function resolveBodyDefaults(requestBody: OpenApiRequestBody | undefined): {
  hasJsonBody: boolean;
  bodyRequired: boolean;
  bodyDefault: string;
} {
  const jsonBody =
    requestBody?.content?.["application/json"] ||
    Object.entries(requestBody?.content || {}).find(([contentType]) => contentType.includes("json"))?.[1];

  if (!jsonBody) {
    return { hasJsonBody: false, bodyRequired: false, bodyDefault: "" };
  }

  const exampleValue =
    jsonBody.example ??
    Object.values(jsonBody.examples || {})[0]?.value ??
    jsonBody.schema?.example ??
    jsonBody.schema?.default;

  const fallbackBySchemaType =
    jsonBody.schema?.type === "object" ? "{}" :
    jsonBody.schema?.type === "array" ? "[]" :
    "";

  return {
    hasJsonBody: true,
    bodyRequired: Boolean(requestBody?.required),
    bodyDefault: exampleValue !== undefined ? toDisplayString(exampleValue) : fallbackBySchemaType,
  };
}

function buildOperations(spec: OpenApiDocument): RawOperation[] {
  const operations: RawOperation[] = [];

  Object.entries(spec.paths || {}).forEach(([path, pathItem]) => {
    const sharedParameters = Array.isArray((pathItem as { parameters?: unknown }).parameters)
      ? (((pathItem as { parameters?: unknown }).parameters as OpenApiParameter[]) || [])
      : [];

    HTTP_METHODS.forEach((method) => {
      const operation = pathItem[method] as
        | {
            tags?: string[];
            summary?: string;
            description?: string;
            parameters?: OpenApiParameter[];
            requestBody?: OpenApiRequestBody;
          }
        | undefined;

      if (!operation) return;

      const parameters = [...sharedParameters, ...(operation.parameters || [])]
        .filter((parameter): parameter is OpenApiParameter => Boolean(parameter?.name && parameter?.in))
        .map((parameter) => ({
          name: parameter.name || "",
          location: parameter.in as ParameterLocation,
          required: Boolean(parameter.required),
          description: parameter.description || "",
          inputType: inferInputType(parameter),
          defaultValue: resolveParameterDefault(parameter),
        }));

      const body = resolveBodyDefaults(operation.requestBody);
      const summary = operation.summary || path.split("/").filter(Boolean).slice(-1)[0] || method.toUpperCase();

      operations.push({
        id: `${method}:${path}`,
        method: method.toUpperCase(),
        path,
        tag: operation.tags?.[0] || "General",
        summary,
        description: operation.description || "",
        parameters,
        hasJsonBody: body.hasJsonBody,
        bodyRequired: body.bodyRequired,
        bodyDefault: body.bodyDefault,
      });
    });
  });

  return operations.sort((a, b) => {
    if (a.tag !== b.tag) return a.tag.localeCompare(b.tag);
    if (a.path !== b.path) return a.path.localeCompare(b.path);
    return a.method.localeCompare(b.method);
  });
}

function methodTone(method: string): string {
  if (method === "GET") return "border-emerald-300/35 bg-emerald-500/22 text-emerald-50";
  if (method === "POST") return "border-cyan-300/35 bg-cyan-500/22 text-cyan-50";
  if (method === "PUT" || method === "PATCH") return "border-amber-300/35 bg-amber-500/22 text-amber-50";
  if (method === "DELETE") return "border-rose-300/35 bg-rose-500/22 text-rose-50";
  return "border-white/10 bg-white/5 text-white/75";
}

function methodPanelTone(method: string): string {
  if (method === "GET") return "border-l-2 border-l-emerald-300/80 bg-[linear-gradient(90deg,rgba(16,185,129,0.08),rgba(2,6,23,0))]";
  if (method === "POST") return "border-l-2 border-l-cyan-300/80 bg-[linear-gradient(90deg,rgba(34,211,238,0.09),rgba(2,6,23,0))]";
  if (method === "PUT" || method === "PATCH") return "border-l-2 border-l-amber-300/80 bg-[linear-gradient(90deg,rgba(245,158,11,0.09),rgba(2,6,23,0))]";
  if (method === "DELETE") return "border-l-2 border-l-rose-300/80 bg-[linear-gradient(90deg,rgba(251,113,133,0.09),rgba(2,6,23,0))]";
  return "border-l-2 border-l-white/10";
}

function extractErrorMessage(payload: unknown, status: number): string {
  if (typeof payload === "string") {
    const trimmed = payload.trim();
    return trimmed || `Request failed with status ${status}`;
  }

  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    const detail = record.detail;
    const detailText = Array.isArray(detail)
      ? detail
          .map((item) => {
            if (typeof item === "string") return item;
            if (item && typeof item === "object" && "msg" in item) return String((item as { msg?: unknown }).msg || "");
            return "";
          })
          .filter(Boolean)
          .join("; ")
      : typeof detail === "string"
        ? detail
        : "";

    const candidates = [record.error, detailText, record.message]
      .map((value) => (typeof value === "string" ? value.trim() : ""))
      .filter(Boolean);

    if (candidates.length > 0) {
      return candidates[0];
    }
  }

  return `Request failed with status ${status}`;
}

export default function RawApiSwaggerClient({ spec }: { spec: OpenApiDocument }) {
  const { selectedBot, selectedUser } = useToolsContext();
  const operations = useMemo(() => buildOperations(spec), [spec]);
  const groupedOperations = useMemo(() => {
    const groups = new Map<string, RawOperation[]>();
    operations.forEach((operation) => {
      const existing = groups.get(operation.tag) || [];
      existing.push(operation);
      groups.set(operation.tag, existing);
    });
    return [...groups.entries()];
  }, [operations]);

  const [filter, setFilter] = useState("");
  const [openTags, setOpenTags] = useState<Set<string>>(
    () => new Set(groupedOperations.slice(0, 2).map(([tag]) => tag))
  );
  const [openOperations, setOpenOperations] = useState<Set<string>>(new Set());
  const [paramValues, setParamValues] = useState<Record<string, Record<string, string>>>({});
  const [bodyValues, setBodyValues] = useState<Record<string, string>>({});
  const [results, setResults] = useState<Record<string, RawResult>>({});
  const [loadingById, setLoadingById] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [fullscreenId, setFullscreenId] = useState<string | null>(null);

  const copyEndpoint = (operationId: string, path: string, event: React.MouseEvent) => {
    event.stopPropagation();
    const proxyPath = `${PROXY_PREFIX}${path}`;
    void copyToClipboard(proxyPath).then((ok) => {
      if (!ok) return;
      setCopiedId(operationId);
      setTimeout(() => setCopiedId((current) => (current === operationId ? null : current)), 1500);
    });
  };

  const visibleGroups = useMemo(() => {
    const normalized = filter.trim().toLowerCase();
    if (!normalized) return groupedOperations;

    return groupedOperations
      .map(([tag, groupOperations]) => [
        tag,
        groupOperations.filter((operation) =>
          [tag, operation.method, operation.path, operation.summary, operation.description]
            .join(" ")
            .toLowerCase()
            .includes(normalized)
        ),
      ] as const)
      .filter(([, groupOperations]) => groupOperations.length > 0);
  }, [filter, groupedOperations]);

  const ensureDefaults = (operation: RawOperation) => {
    setParamValues((previous) => {
      if (previous[operation.id]) return previous;

      const defaults = Object.fromEntries(
        operation.parameters.map((parameter) => {
          let value = parameter.defaultValue;

          if (!value && selectedBot && (parameter.name === "bot_id" || parameter.name === "botId" || parameter.name === "scope_id")) {
            value = selectedBot;
          }

          if (!value && selectedUser && parameter.name === "user_id") {
            value = selectedUser;
          }

          return [parameter.name, value];
        })
      );

      return { ...previous, [operation.id]: defaults };
    });

    setBodyValues((previous) => {
      if (previous[operation.id] !== undefined) return previous;
      return { ...previous, [operation.id]: operation.bodyDefault };
    });
  };

  const toggleTag = (tag: string) => {
    setOpenTags((previous) => {
      const next = new Set(previous);
      if (next.has(tag)) {
        next.delete(tag);
      } else {
        next.add(tag);
      }
      return next;
    });
  };

  const toggleOperation = (operation: RawOperation) => {
    ensureDefaults(operation);
    setOpenOperations((previous) => {
      const next = new Set(previous);
      if (next.has(operation.id)) {
        next.delete(operation.id);
      } else {
        next.add(operation.id);
      }
      return next;
    });
  };

  const setParamValue = (operationId: string, name: string, value: string) => {
    setParamValues((previous) => ({
      ...previous,
      [operationId]: {
        ...(previous[operationId] || {}),
        [name]: value,
      },
    }));
  };

  const executeOperation = async (operation: RawOperation) => {
    ensureDefaults(operation);
    setLoadingById((previous) => ({ ...previous, [operation.id]: true }));

    try {
      const params = paramValues[operation.id] || {};
      let url = `${PROXY_PREFIX}${operation.path}`;
      const searchParams = new URLSearchParams();
      const headers = new Headers();

      for (const parameter of operation.parameters) {
        const rawValue = (params[parameter.name] || "").trim();

        if (!rawValue) {
          if (parameter.required || (parameter.location === "path" && url.includes(`{${parameter.name}}`))) {
            throw new Error(`Missing required ${parameter.location} parameter: ${parameter.name}`);
          }
          continue;
        }

        if (parameter.location === "path") {
          url = url.replace(`{${parameter.name}}`, encodeURIComponent(rawValue));
          continue;
        }

        if (parameter.location === "query") {
          searchParams.append(parameter.name, rawValue);
          continue;
        }

        if (parameter.location === "header") {
          headers.set(parameter.name, rawValue);
        }
      }

      if (url.includes("{")) {
        throw new Error("One or more required path parameters are still unresolved.");
      }

      const requestUrl = searchParams.toString() ? `${url}?${searchParams.toString()}` : url;
      const options: RequestInit = {
        method: operation.method,
        headers,
      };

      if (operation.hasJsonBody && MUTATING_METHODS.has(operation.method)) {
        const rawBody = (bodyValues[operation.id] || "").trim();

        if (!rawBody && operation.bodyRequired) {
          throw new Error("This endpoint requires a JSON body.");
        }

        if (rawBody) {
          try {
            const parsed = JSON.parse(rawBody);
            headers.set("Content-Type", "application/json");
            options.body = JSON.stringify(parsed);
          } catch {
            throw new Error("Body must be valid JSON.");
          }
        }
      }

      const response = await fetch(requestUrl, options);
      const contentType = response.headers.get("content-type") || "";
      const payload = contentType.includes("application/json")
        ? await response.json().catch(() => null)
        : await response.text().catch(() => "");

      setResults((previous) => ({
        ...previous,
        [operation.id]: {
          success: response.ok,
          status: response.status,
          data: payload,
          error: response.ok ? undefined : extractErrorMessage(payload, response.status),
        },
      }));
    } catch (error) {
      setResults((previous) => ({
        ...previous,
        [operation.id]: {
          success: false,
          status: 0,
          data: null,
          error: error instanceof Error ? error.message : "Request failed",
        },
      }));
    } finally {
      setLoadingById((previous) => ({ ...previous, [operation.id]: false }));
    }
  };

  const fullscreenOperation = fullscreenId ? operations.find((operation) => operation.id === fullscreenId) : undefined;
  const fullscreenResult = fullscreenId ? results[fullscreenId] : undefined;

  return (
    <div className="tools-swagger h-full min-h-[60vh] overflow-auto p-2 md:p-3">
      <div className="tools-raw-browser mx-auto flex max-w-6xl flex-col gap-3">
        <div className="sticky top-0 z-10 rounded-xl border border-white/10 bg-slate-950/92 p-2.5 backdrop-blur-xl">
          <label className="flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] px-3 py-2">
            <Search className="h-4 w-4 text-cyan-200/80" />
            <input
              type="text"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Filter by tag, method, path, or summary"
              className="w-full bg-transparent text-body text-white outline-none placeholder:text-white/35"
            />
          </label>
        </div>

        {visibleGroups.length === 0 ? (
          <div className="rounded-xl border border-white/10 bg-white/[0.03] px-4 py-5 text-body text-white/55">
            No endpoints match the current filter.
          </div>
        ) : null}

        {visibleGroups.map(([tag, groupOperations]) => {
          const tagOpen = filter.trim().length > 0 || openTags.has(tag);

          return (
            <section key={tag} className="rounded-xl border border-white/10 bg-white/[0.03]">
              <button
                type="button"
                onClick={() => toggleTag(tag)}
                className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left"
              >
                <div className="min-w-0 flex flex-1 items-center gap-3">
                  <span className="shrink-0 rounded-md border border-cyan-300/12 bg-cyan-500/8 px-2 py-1 text-caption font-semibold uppercase tracking-[0.18em] text-cyan-200/60">
                    Tag
                  </span>
                  <h2 className="truncate text-body font-semibold text-white">{tag}</h2>
                  <span className="shrink-0 text-caption text-white/45">{groupOperations.length} endpoints</span>
                </div>
                {tagOpen ? (
                  <ChevronDown className="h-4 w-4 text-white/45" />
                ) : (
                  <ChevronRight className="h-4 w-4 text-white/45" />
                )}
              </button>

              {tagOpen ? (
                <div className="border-t border-white/8 px-2.5 py-2.5">
                  <div className="flex flex-col gap-2">
                    {groupOperations.map((operation) => {
                      const operationOpen = openOperations.has(operation.id);
                      const isLoading = Boolean(loadingById[operation.id]);
                      const result = results[operation.id];
                      const currentParams = paramValues[operation.id] || {};

                      return (
                        <div
                          key={operation.id}
                          className={`overflow-hidden rounded-lg border border-white/10 bg-slate-950/60 ${methodPanelTone(operation.method)}`}
                        >
                          <button
                            type="button"
                            onClick={() => toggleOperation(operation)}
                            className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left"
                          >
                            <span className={`inline-flex min-w-[62px] items-center justify-center rounded-md border px-2 py-1 text-caption font-semibold tracking-[0.16em] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] ${methodTone(operation.method)}`}>
                              {operation.method}
                            </span>
                            <div className="min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                                <code className="text-label font-semibold text-white/88 select-all">{operation.path}</code>
                                <button
                                  type="button"
                                  onClick={(event) => copyEndpoint(operation.id, operation.path, event)}
                                  className="shrink-0 p-0.5 rounded text-white/25 hover:text-white/60 hover:bg-white/5 transition-colors"
                                  title="Copy proxy path"
                                >
                                  {copiedId === operation.id ? (
                                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                                  ) : (
                                    <Copy className="h-3.5 w-3.5" />
                                  )}
                                </button>
                                <span className="text-caption text-white/48">{operation.summary}</span>
                              </div>
                            </div>
                            {operationOpen ? (
                              <ChevronDown className="h-4 w-4 shrink-0 text-white/40" />
                            ) : (
                              <ChevronRight className="h-4 w-4 shrink-0 text-white/40" />
                            )}
                          </button>

                          {operationOpen ? (
                            <div className="border-t border-white/8 px-3 pb-3 pt-2.5">
                              {operation.description ? (
                                <p className="mb-2.5 text-caption leading-5 text-white/55">{operation.description}</p>
                              ) : null}

                              <div className="grid grid-cols-1 gap-2.5 lg:grid-cols-[minmax(0,0.9fr)_minmax(320px,1.1fr)]">
                                <div className="min-w-0 space-y-2.5">
                                  {operation.parameters.length > 0 ? (
                                    <div className="rounded-lg border border-white/8 bg-black/20 p-2.5">
                                      <p className="text-caption font-semibold uppercase tracking-[0.16em] text-white/40">
                                        Parameters
                                      </p>
                                      <div className="mt-2.5 space-y-2.5">
                                        {operation.parameters.map((parameter) => (
                                          <label key={`${operation.id}:${parameter.name}`} className="block">
                                            <div className="mb-1 flex items-center gap-1.5 text-caption">
                                              <span className="font-medium text-white/70">{parameter.name}</span>
                                              <span className="rounded-full border border-white/10 px-1.5 py-0.5 uppercase tracking-[0.14em] text-caption text-white/40">
                                                {parameter.location}
                                              </span>
                                              {parameter.required ? (
                                                <span className="text-caption font-semibold uppercase tracking-[0.14em] text-rose-200/70">required</span>
                                              ) : null}
                                            </div>
                                            <input
                                              type={parameter.inputType === "number" ? "number" : "text"}
                                              value={currentParams[parameter.name] || ""}
                                              onChange={(event) => setParamValue(operation.id, parameter.name, event.target.value)}
                                              placeholder={parameter.description || parameter.name}
                                              className="w-full rounded-lg border border-white/10 bg-slate-950/85 px-3 py-2 text-body text-white outline-none placeholder:text-white/30"
                                            />
                                            {parameter.description ? (
                                              <p className="mt-1 text-caption leading-4 text-white/40">{parameter.description}</p>
                                            ) : null}
                                          </label>
                                        ))}
                                      </div>
                                    </div>
                                  ) : null}

                                  {operation.hasJsonBody ? (
                                    <div className="rounded-lg border border-white/8 bg-black/20 p-2.5">
                                      <div className="mb-2 flex items-center justify-between gap-2">
                                        <p className="text-caption font-semibold uppercase tracking-[0.16em] text-white/40">
                                          JSON Body
                                        </p>
                                        {operation.bodyRequired ? (
                                          <span className="text-caption font-semibold uppercase tracking-[0.14em] text-rose-200/70">required</span>
                                        ) : (
                                          <span className="text-caption font-semibold uppercase tracking-[0.14em] text-white/35">optional</span>
                                        )}
                                      </div>
                                      <Textarea
                                        autoGrow
                                        minRows={6}
                                        maxRows={16}
                                        value={bodyValues[operation.id] ?? operation.bodyDefault}
                                        onChange={(event) =>
                                          setBodyValues((previous) => ({ ...previous, [operation.id]: event.target.value }))
                                        }
                                        className="!rounded-lg !border-white/10 !bg-slate-950/85 font-mono !text-caption placeholder:!text-white/30"
                                        placeholder="{}"
                                      />
                                    </div>
                                  ) : null}
                                </div>

                                <div className="min-w-0 space-y-2.5">
                                  <div className="rounded-lg border border-white/8 bg-black/20 p-2.5">
                                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                                      <div>
                                        <p className="text-caption font-semibold uppercase tracking-[0.16em] text-white/40">Execution</p>
                                        <p className="mt-0.5 text-caption leading-4 text-white/45">
                                          Requests execute against the local proxied path shown above.
                                        </p>
                                      </div>
                                      <button
                                        type="button"
                                        onClick={() => void executeOperation(operation)}
                                        disabled={isLoading}
                                        className="inline-flex items-center gap-2 rounded-lg border border-cyan-300/25 bg-gradient-to-r from-cyan-500/24 to-blue-500/24 px-3.5 py-2 text-body font-semibold text-cyan-100 transition hover:from-cyan-500/30 hover:to-blue-500/30 disabled:opacity-60"
                                      >
                                        {isLoading ? (
                                          <>
                                            <Loader2 className="h-4 w-4 animate-spin" />
                                            Running
                                          </>
                                        ) : (
                                          <>
                                            <Play className="h-4 w-4" />
                                            Execute
                                          </>
                                        )}
                                      </button>
                                    </div>

                                    {result ? (
                                      <div className="mt-2.5 rounded-lg border border-white/8 bg-white/[0.02] p-2.5">
                                        <div className="mb-2 flex items-center gap-2 text-caption">
                                          {result.success ? (
                                            <CheckCircle2 className="h-4 w-4 text-emerald-300/80" />
                                          ) : (
                                            <CircleSlash2 className="h-4 w-4 text-rose-300/80" />
                                          )}
                                          <span className={result.success ? "text-emerald-100/80" : "text-rose-100/80"}>
                                            {result.success ? "Request completed" : result.error || "Request failed"}
                                          </span>
                                          {result.status ? (
                                            <span className="rounded-full border border-white/10 px-1.5 py-0.5 text-white/50">
                                              {result.status}
                                            </span>
                                          ) : null}
                                          <button
                                            type="button"
                                            onClick={() => setFullscreenId(operation.id)}
                                            className="ml-auto inline-flex shrink-0 items-center gap-1 rounded-md border border-white/10 px-1.5 py-0.5 text-caption text-white/50 transition-colors hover:border-white/20 hover:bg-white/5 hover:text-white/80"
                                            title="Open response full screen"
                                          >
                                            <Maximize2 className="h-3.5 w-3.5" />
                                            <span className="hidden sm:inline">Full screen</span>
                                          </button>
                                        </div>
                                        <ToolResultViewer
                                          data={result.data}
                                          error={result.error}
                                          success={result.success}
                                          status={result.status}
                                          endpoint={operation.path}
                                          method={operation.method}
                                          botId={selectedBot}
                                        />
                                      </div>
                                    ) : (
                                      <p className="mt-2.5 text-caption text-white/40">
                                        No response yet. Fill the fields you need, then execute the request.
                                      </p>
                                    )}
                                  </div>
                                </div>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : null}
            </section>
          );
        })}
      </div>

      {fullscreenOperation && fullscreenResult ? (
        <RawResultFullscreenModal
          method={fullscreenOperation.method}
          path={fullscreenOperation.path}
          result={fullscreenResult}
          toneClassName={methodTone(fullscreenOperation.method)}
          botId={selectedBot}
          onClose={() => setFullscreenId(null)}
        />
      ) : null}
    </div>
  );
}
