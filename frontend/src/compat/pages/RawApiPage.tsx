/**
 * Vite SPA wrapper for the Raw API tools page.
 *
 * The Next.js page.tsx is an async Server Component that fetches the
 * OpenAPI spec from the backend at render time. In the SPA we fetch
 * it client-side via the proxy endpoint, then render the same
 * RawApiSwaggerClient component.
 */

import { useEffect, useMemo, useState } from "react";
import RawApiSwaggerClient from "@/app/(app)/(dashboard)/tools/raw/RawApiSwaggerClient";

type OpenApiDocument = {
  paths?: Record<string, Record<string, unknown>>;
  info?: Record<string, unknown>;
  [key: string]: unknown;
};

export default function RawApiPage() {
  const [spec, setSpec] = useState<OpenApiDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function fetchSpec() {
      setLoading(true);
      setFailure(null);
      try {
        const res = await fetch("/api/chat/proxy/openapi.json");
        if (cancelled) return;
        if (res.ok) {
          setSpec(await res.json());
        } else {
          // TASK-3093: say what failed instead of guessing at reachability.
          let code = "";
          try {
            const body = await res.json();
            code = body?.code ?? body?.error ?? "";
          } catch { /* non-JSON body */ }
          setFailure(`HTTP ${res.status}${code ? ` (${code})` : ""}`);
        }
      } catch (err) {
        if (!cancelled) setFailure(err instanceof Error ? err.message : "Network error");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    fetchSpec();
    return () => { cancelled = true; };
  }, [attempt]);

  const paths = useMemo(
    () => Object.values((spec?.paths as Record<string, Record<string, unknown>>) || {}),
    [spec],
  );
  const pathCount = paths.length;
  const operationCount = paths.reduce(
    (count, pathItem) => count + Object.keys(pathItem || {}).length,
    0,
  );
  const tagCount = useMemo(() => {
    return new Set(
      paths.flatMap((pathItem) =>
        Object.values(pathItem || {}).flatMap((operation) =>
          Array.isArray((operation as { tags?: unknown }).tags)
            ? ((operation as { tags?: string[] }).tags || [])
            : [],
        ),
      ),
    ).size;
  }, [paths]);

  if (loading) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="text-body text-white/50">Loading API spec...</div>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <section className="rounded-xl border border-cyan-300/12 bg-[linear-gradient(135deg,rgba(2,6,23,0.96),rgba(15,23,42,0.92),rgba(8,47,73,0.32))] px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex min-w-0 items-center gap-3">
            <h1 className="text-body font-semibold text-white">Raw API</h1>
            <p className="hidden text-caption text-white/52 md:block">
              Spec-driven endpoint explorer through the UI proxy.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-caption">
            <span className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-white/70">
              {pathCount} paths
            </span>
            <span className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-white/70">
              {operationCount} ops
            </span>
            <span className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-white/70">
              {tagCount} tags
            </span>
            <code className="rounded-full border border-cyan-300/14 bg-cyan-500/[0.06] px-2.5 py-1 text-cyan-100">
              /api/chat/proxy/*
            </code>
          </div>
        </div>
      </section>

      <section className="h-full min-h-0 overflow-hidden rounded-2xl border border-white/10 bg-black/20">
        {spec ? (
          <RawApiSwaggerClient spec={spec} />
        ) : (
          <div className="flex min-h-[60vh] items-center justify-center p-6 text-center">
            <div className="max-w-lg rounded-xl border border-rose-300/20 bg-rose-500/10 p-5">
              <h2 className="text-body font-semibold text-rose-100">
                OpenAPI spec unavailable
              </h2>
              <p className="mt-2 text-body text-rose-100/70">
                The OpenAPI document request failed
                {failure ? `: ${failure}` : ""}.
              </p>
              <button
                type="button"
                onClick={() => setAttempt((n) => n + 1)}
                className="mt-4 rounded-lg border border-rose-300/30 px-3 py-1.5 text-body text-rose-100 hover:bg-rose-500/20"
              >
                Retry
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
