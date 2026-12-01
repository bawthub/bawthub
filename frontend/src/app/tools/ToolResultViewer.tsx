"use client";

import React, { useState, useCallback, useMemo } from "react";
import JsonView from "@uiw/react-json-view";
import { bawthubDarkTheme } from "./JsonTree";
import { Trash2, Loader2, Copy, Check, ChevronDown, ChevronRight, Eye, EyeOff } from "lucide-react";

/**
 * Determines what kind of resource an API result contains,
 * based on the tool endpoint and response structure.
 */
type ResourceType = "history-message" | "memory" | "summary" | null;

function detectResourceType(endpoint: string, data: unknown): ResourceType {
  if (!data) return null;

  // Check the endpoint path
  if (endpoint.includes("/history/summaries")) return "summary";
  if (endpoint.includes("/history")) return "history-message";
  if (endpoint.includes("/memory/search")) return "memory";
  if (endpoint.includes("/memory/list")) return "memory";
  if (endpoint.includes("/memory/stats")) return null; // stats, not a list

  return null;
}

/**
 * Extract the array of items from the API response.
 * Different endpoints wrap arrays differently.
 */
function extractItemArray(data: unknown): { items: unknown[]; key: string } | null {
  if (Array.isArray(data)) return { items: data, key: "" };
  if (!data || typeof data !== "object") return null;

  const record = data as Record<string, unknown>;

  // Common response shapes
  for (const key of [
    "messages",
    "memories",
    "summaries",
    "results",
    "turns",
    "jobs",
    "runs",
    "tasks",
    "settings",
    "attributes",
    "profiles",
    "items",
    "data",
  ]) {
    const value = record[key];
    if (Array.isArray(value) && value.length > 0) {
      return { items: value, key };
    }
  }

  return null;
}

const TIME_SORT_KEYS = [
  "timestamp",
  "created_at",
  "updated_at",
  "started_at",
  "finished_at",
  "last_run_at",
  "next_run_at",
  "session_start_time",
  "session_end_time",
] as const;

const ISO_WITHOUT_TIMEZONE_RE = /^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?$/;

function normalizeTimestampString(value: string): string {
  const trimmed = value.trim();
  if (ISO_WITHOUT_TIMEZONE_RE.test(trimmed)) {
    return `${trimmed.replace(" ", "T")}Z`;
  }
  return trimmed;
}

function toEpochMs(value: unknown): number | null {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    return value > 1e12 ? value : value * 1000;
  }

  if (typeof value === "string") {
    const trimmed = normalizeTimestampString(value);
    if (!trimmed) return null;

    const numeric = Number(trimmed);
    if (Number.isFinite(numeric)) {
      return numeric > 1e12 ? numeric : numeric * 1000;
    }

    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : parsed;
  }

  return null;
}

function getSortTimestamp(item: unknown): number | null {
  if (!item || typeof item !== "object") return null;

  const record = item as Record<string, unknown>;
  for (const key of TIME_SORT_KEYS) {
    const ts = toEpochMs(record[key]);
    if (ts !== null) return ts;
  }

  return null;
}

function sortByMostRecentWhenPossible(items: unknown[]): unknown[] {
  if (items.length < 2) return items;

  const decorated = items.map((item, index) => ({
    item,
    index,
    timestamp: getSortTimestamp(item),
  }));

  if (!decorated.some((entry) => entry.timestamp !== null)) {
    return items;
  }

  return decorated
    .sort((a, b) => {
      if (a.timestamp === null && b.timestamp === null) return a.index - b.index;
      if (a.timestamp === null) return 1;
      if (b.timestamp === null) return -1;
      if (a.timestamp === b.timestamp) return a.index - b.index;
      return b.timestamp - a.timestamp;
    })
    .map((entry) => entry.item);
}

interface ToolResultViewerProps {
  data: unknown;
  error?: string;
  success: boolean;
  status?: number;
  endpoint: string;
  method: string;
  botId?: string;
  onItemDeleted?: (id: string) => void;
}

interface DeleteState {
  [id: string]: "confirming" | "deleting" | "deleted";
}

interface DisplayItem {
  id?: string;
  role?: string;
  content?: string;
  text?: string;
  summary?: string;
  importance?: number;
  timestamp?: number | string;
  created_at?: number | string;
  tags?: string[];
  [key: string]: unknown;
}

function asDisplayItem(value: unknown): DisplayItem {
  if (value && typeof value === "object") return value as DisplayItem;
  return {};
}

export default function ToolResultViewer({
  data,
  error,
  success,
  status,
  endpoint,
  method,
  botId,
  onItemDeleted,
}: ToolResultViewerProps) {
  const [deleteState, setDeleteState] = useState<DeleteState>({});
  const [copied, setCopied] = useState(false);
  const [viewMode, setViewMode] = useState<"tree" | "raw">("tree");
  // Start with all items collapsed — header shows preview, expand for full content
  const [expandedItems, setExpandedItems] = useState<Set<string>>(new Set());

  const resourceType = useMemo(
    () => detectResourceType(endpoint, data),
    [endpoint, data]
  );

  const itemArray = useMemo(() => {
    const extracted = extractItemArray(data);
    if (!extracted) return null;
    return {
      ...extracted,
      items: sortByMostRecentWhenPossible(extracted.items),
    };
  }, [data]);

  const normalizedData = useMemo(() => {
    if (!itemArray) return data;
    if (Array.isArray(data)) return itemArray.items;
    if (!itemArray.key || !data || typeof data !== "object") return data;

    return {
      ...(data as Record<string, unknown>),
      [itemArray.key]: itemArray.items,
    };
  }, [data, itemArray]);

  const canDelete = resourceType === "history-message" || resourceType === "memory";

  const handleDelete = useCallback(
    async (itemId: string) => {
      const currentState = deleteState[itemId];

      if (currentState !== "confirming") {
        // First click — ask for confirmation
        setDeleteState((prev) => ({ ...prev, [itemId]: "confirming" }));
        return;
      }

      // Second click — do the delete
      setDeleteState((prev) => ({ ...prev, [itemId]: "deleting" }));

      try {
        let deleteUrl: string;
        if (resourceType === "history-message") {
          deleteUrl = `/api/chat/history/${itemId}`;
        } else if (resourceType === "memory") {
          deleteUrl = `/api/chat/memory/${itemId}`;
        } else {
          return;
        }

        if (botId) {
          deleteUrl += `?bot_id=${encodeURIComponent(botId)}`;
        }

        const response = await fetch(deleteUrl, { method: "DELETE" });
        if (response.ok) {
          setDeleteState((prev) => ({ ...prev, [itemId]: "deleted" }));
          onItemDeleted?.(itemId);
        } else {
          // Reset on failure
          setDeleteState((prev) => {
            const next = { ...prev };
            delete next[itemId];
            return next;
          });
        }
      } catch {
        setDeleteState((prev) => {
          const next = { ...prev };
          delete next[itemId];
          return next;
        });
      }
    },
    [deleteState, resourceType, botId, onItemDeleted]
  );

  const cancelDelete = useCallback((itemId: string) => {
    setDeleteState((prev) => {
      const next = { ...prev };
      delete next[itemId];
      return next;
    });
  }, []);

  const copyToClipboard = useCallback(async () => {
    const text = JSON.stringify(data || error, null, 2);
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [data, error]);

  const toggleItemExpand = useCallback((id: string) => {
    setExpandedItems((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const displayData = success ? (normalizedData ?? error) : (error ?? data);

  // If we have a deletable list, show the enriched card view
  if (success && canDelete && itemArray && itemArray.items.length > 0) {
    return (
      <div className="flex flex-col h-full">
        {/* Header bar */}
        <div className="shrink-0 flex items-center justify-between px-3 py-1.5 border-b border-white/5">
          <div className="flex items-center gap-2">
            <span className="text-caption text-emerald-400 font-medium">
              ✓ {itemArray.items.filter((i) => deleteState[asDisplayItem(i).id ?? ""] !== "deleted").length} items
            </span>
            {Object.values(deleteState).filter((s) => s === "deleted").length > 0 && (
              <span className="text-caption text-red-400/60">
                ({Object.values(deleteState).filter((s) => s === "deleted").length} deleted)
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setViewMode(viewMode === "tree" ? "raw" : "tree")}
              className="px-2 py-0.5 rounded text-caption font-medium text-white/40 hover:text-white/70 hover:bg-white/5 transition-colors"
              title={viewMode === "tree" ? "Show as JSON tree" : "Show as cards"}
            >
              {viewMode === "tree" ? (
                <><Eye className="w-3 h-3 inline mr-1" />Cards</>
              ) : (
                <><EyeOff className="w-3 h-3 inline mr-1" />JSON</>
              )}
            </button>
            <button
              onClick={copyToClipboard}
              className="p-1 rounded text-white/30 hover:text-white/60 hover:bg-white/5 transition-colors"
              title="Copy JSON"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {viewMode === "raw" ? (
          /* JSON tree view */
          <div className="flex-1 min-h-0 overflow-auto p-2">
            <JsonView
              value={(data && typeof data === "object" ? data : { value: data }) as object}
              style={bawthubDarkTheme}
              displayDataTypes={false}
              displayObjectSize={false}
              shortenTextAfterLength={120}
              collapsed={2}
            />
          </div>
        ) : (
          /* Card list view with actions */
          <div className="flex-1 min-h-0 overflow-auto">
            {itemArray.items.map((rawItem, index) => {
              const item = asDisplayItem(rawItem);
              const itemId = item.id;
              const state = itemId ? deleteState[itemId] : undefined;
              if (state === "deleted") return null;

              const isExpanded = itemId ? expandedItems.has(itemId) : false;
              const previewSource = item.content || item.text || item.summary || JSON.stringify(rawItem).slice(0, 100);
              const previewText = String(previewSource);
              const shortPreview = previewText.length > 80 ? previewText.slice(0, 80) + "…" : previewText;

              return (
                <div
                  key={itemId || index}
                  className={`border-b border-white/5 last:border-b-0 transition-colors ${
                    state === "confirming" ? "bg-red-500/5" : "hover:bg-white/[0.02]"
                  }`}
                >
                  {/* Item header row */}
                  <div
                    className="flex items-center gap-2 px-3 py-1.5 min-h-[2rem] cursor-pointer"
                    onClick={() => itemId && toggleItemExpand(itemId)}
                  >
                    <span className="text-white/30 shrink-0">
                      {isExpanded ? (
                        <ChevronDown className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5" />
                      )}
                    </span>

                    {/* Item summary */}
                    <div className="flex-1 min-w-0 flex items-center gap-2">
                      {item.role && (
                        <span
                          className={`shrink-0 px-1.5 py-0.5 rounded text-caption font-semibold tracking-wide ${
                            item.role === "user"
                              ? "bg-blue-500/20 text-blue-300 border border-blue-500/20"
                              : item.role === "assistant"
                              ? "bg-purple-500/20 text-purple-300 border border-purple-500/20"
                              : "bg-white/10 text-white/50 border border-white/10"
                          }`}
                        >
                          {item.role}
                        </span>
                      )}
                      {item.importance !== undefined && (
                        <span className="shrink-0 px-1.5 py-0.5 rounded text-caption font-mono text-amber-300/70 bg-amber-500/10 border border-amber-500/15">
                          {(item.importance * 100).toFixed(0)}%
                        </span>
                      )}
                      <span className="text-caption text-white/70 truncate">
                        {shortPreview}
                      </span>
                      {item.timestamp !== undefined && (
                        <span className="shrink-0 text-caption text-white/25 ml-auto">
                          {typeof item.timestamp === "number"
                            ? formatTimestamp(item.timestamp)
                            : String(item.timestamp)}
                        </span>
                      )}
                      {item.created_at !== undefined && item.timestamp === undefined && (
                        <span className="shrink-0 text-caption text-white/25 ml-auto">
                          {typeof item.created_at === "string"
                            ? item.created_at.slice(0, 16).replace("T", " ")
                            : formatTimestamp(item.created_at)}
                        </span>
                      )}
                    </div>

                    {/* Delete button */}
                    {canDelete && itemId && (
                      <div className="shrink-0 flex items-center gap-1">
                        {state === "confirming" && (
                          <>
                            <button
                              onClick={() => cancelDelete(itemId)}
                              className="px-1.5 py-0.5 rounded text-caption text-white/50 hover:text-white/80 hover:bg-white/5"
                            >
                              cancel
                            </button>
                            <button
                              onClick={() => handleDelete(itemId)}
                              className="px-1.5 py-0.5 rounded text-caption text-red-400 hover:text-red-300 bg-red-500/10 hover:bg-red-500/20 border border-red-500/20"
                            >
                              confirm delete
                            </button>
                          </>
                        )}
                        {state === "deleting" && (
                          <Loader2 className="w-3.5 h-3.5 text-red-400/60 animate-spin" />
                        )}
                        {!state && (
                          <button
                            onClick={() => handleDelete(itemId)}
                            className="p-1 rounded text-white/15 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                            title="Delete this item"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Expanded content */}
                  {isExpanded && (
                    <div className="pl-8 pr-3 pb-2">
                      {(item.content || item.text || item.summary) ? (
                        <p className="text-caption text-white/50 whitespace-pre-wrap break-words leading-relaxed">
                          {item.content || item.text || item.summary}
                        </p>
                      ) : (
                        <div className="text-caption">
                          <JsonView
                            value={(rawItem && typeof rawItem === "object" ? rawItem : { value: rawItem }) as object}
                            style={bawthubDarkTheme}
                            displayDataTypes={false}
                            displayObjectSize={false}
                            shortenTextAfterLength={200}
                            collapsed={1}
                          />
                        </div>
                      )}

                      {/* Tags */}
                      {item.tags && item.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1 mt-1.5">
                          {item.tags.map((tag: string, i: number) => (
                            <span
                              key={i}
                              className="px-1.5 py-0.5 rounded text-caption bg-white/5 text-white/40 border border-white/5"
                            >
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // Default: JSON tree view for non-list results
  return (
    <div className="flex flex-col h-full">
      <div className="shrink-0 flex items-center justify-between px-3 py-1.5 border-b border-white/5">
        <span className={`text-caption font-medium ${success ? "text-emerald-400" : "text-red-400"}`}>
          {success ? "✓ Success" : "✗ Error"}
          {status && <span className="text-white/30 ml-1.5">(HTTP {status})</span>}
        </span>
        <div className="flex items-center gap-1">
          <code className="text-caption text-white/25">{method} {endpoint}</code>
          <button
            onClick={copyToClipboard}
            className="p-1 rounded text-white/30 hover:text-white/60 hover:bg-white/5 transition-colors"
            title="Copy JSON"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-auto p-2">
        {typeof displayData === "object" && displayData !== null ? (
          <JsonView
            value={displayData as object}
            style={bawthubDarkTheme}
            displayDataTypes={false}
            displayObjectSize={true}
            shortenTextAfterLength={120}
            collapsed={3}
          />
        ) : (
          <pre className="text-caption text-white/70 whitespace-pre-wrap break-words">
            {String(displayData)}
          </pre>
        )}
      </div>
    </div>
  );
}

function formatTimestamp(ts: number): string {
  try {
    // Detect seconds vs milliseconds
    const ms = ts > 1e12 ? ts : ts * 1000;
    const d = new Date(ms);
    const now = new Date();
    const diffMs = now.getTime() - d.getTime();
    const diffMins = Math.floor(diffMs / 60000);

    if (diffMins < 1) return "just now";
    if (diffMins < 60) return `${diffMins}m ago`;
    if (diffMins < 1440) return `${Math.floor(diffMins / 60)}h ago`;
    if (diffMins < 10080) return `${Math.floor(diffMins / 1440)}d ago`;

    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  } catch {
    return "";
  }
}
