"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Hidden performance overlay, mounted in every build and toggled with
 * Ctrl+Shift+K. Shows navigation timing, web vitals, JS heap, re-render
 * count and slow fetches; it only measures while visible.
 */
export default function PerformanceOverlay() {
  const [visible, setVisible] = useState(false);
  const [metrics, setMetrics] = useState<{
    ttfb: number;
    fcp: number;
    lcp: number;
    domReady: number;
    load: number;
    jsHeap: number;
    renderCount: number;
    slowFetches: { url: string; duration: number }[];
  }>({
    ttfb: 0,
    fcp: 0,
    lcp: 0,
    domReady: 0,
    load: 0,
    jsHeap: 0,
    renderCount: 0,
    slowFetches: [],
  });
  // Debug-only counters live in refs (cross-render mutable counters that
  // shouldn't trigger re-renders). The renderCountRef is bumped inside an
  // effect with no deps so it increments after each commit.
  const renderCountRef = useRef(0);
  useEffect(() => {
    renderCountRef.current += 1;
  });

  useEffect(() => {
    const toggle = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key === "K") {
        setVisible((v) => !v);
      }
    };
    window.addEventListener("keydown", toggle);
    return () => window.removeEventListener("keydown", toggle);
  }, []);

  // Intercept fetch to track slow requests
  useEffect(() => {
    if (!visible) return;

    const slowFetches: { url: string; duration: number }[] = [];
    const origFetch = window.fetch;

    window.fetch = async function (...args) {
      const url = typeof args[0] === "string" ? args[0] : (args[0] as Request)?.url || "unknown";
      const start = performance.now();
      try {
        const res = await origFetch.apply(this, args);
        const duration = performance.now() - start;
        if (duration > 200) {
          const short = url.replace(/https?:\/\/[^/]+/, "").split("?")[0];
          slowFetches.push({ url: short, duration: Math.round(duration) });
          // Keep only last 10
          if (slowFetches.length > 10) slowFetches.shift();
          setMetrics((prev) => ({ ...prev, slowFetches: [...slowFetches] }));
        }
        return res;
      } catch (e) {
        const duration = performance.now() - start;
        if (duration > 200) {
          const short = url.replace(/https?:\/\/[^/]+/, "").split("?")[0];
          slowFetches.push({ url: short, duration: Math.round(duration) });
          if (slowFetches.length > 10) slowFetches.shift();
          setMetrics((prev) => ({ ...prev, slowFetches: [...slowFetches] }));
        }
        throw e;
      }
    };

    return () => {
      window.fetch = origFetch;
    };
  }, [visible]);

  // Collect Web Vitals + Navigation Timing
  useEffect(() => {
    if (!visible) return;

    const update = () => {
      const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
      const fcp = performance.getEntriesByName("first-contentful-paint")[0] as PerformancePaintTiming | undefined;

      const mem = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory;

      setMetrics((prev) => ({
        ...prev,
        ttfb: nav ? Math.round(nav.responseStart - nav.requestStart) : prev.ttfb,
        domReady: nav ? Math.round(nav.domContentLoadedEventEnd - nav.fetchStart) : prev.domReady,
        load: nav ? Math.round(nav.loadEventEnd - nav.fetchStart) : prev.load,
        fcp: fcp ? Math.round(fcp.startTime) : prev.fcp,
        jsHeap: mem ? Math.round(mem.usedJSHeapSize / 1024 / 1024) : prev.jsHeap,
        renderCount: renderCountRef.current,
      }));
    };

    // LCP observer
    let lcpValue = 0;
    let lcpObs: PerformanceObserver | undefined;
    try {
      lcpObs = new PerformanceObserver((list) => {
        const entries = list.getEntries();
        const last = entries[entries.length - 1];
        if (last) {
          lcpValue = Math.round(last.startTime);
          setMetrics((prev) => ({ ...prev, lcp: lcpValue }));
        }
      });
      lcpObs.observe({ type: "largest-contentful-paint", buffered: true });
    } catch {
      // LCP not supported
    }

    update();
    const id = setInterval(update, 1000);
    return () => {
      clearInterval(id);
      lcpObs?.disconnect();
    };
  }, [visible]);

  if (!visible) return null;

  const { ttfb, fcp, lcp, domReady, load, jsHeap, renderCount, slowFetches } = metrics;

  const metric = (label: string, value: number | string, unit = "ms", warn = 1000, bad = 3000) => {
    const num = typeof value === "number" ? value : 0;
    const color = num > bad ? "text-red-400" : num > warn ? "text-amber-400" : "text-emerald-400";
    return (
      <div className="flex justify-between gap-3">
        <span className="text-white/50">{label}</span>
        <span className={color}>
          {value}
          {unit}
        </span>
      </div>
    );
  };

  return (
    <div
      className="fixed bottom-4 right-4 z-[99999] w-72 rounded-xl border border-white/15 bg-slate-900/95 p-3 text-caption font-mono backdrop-blur-lg shadow-2xl"
      style={{ pointerEvents: "auto" }}
    >
      <div className="mb-2 flex items-center justify-between">
        <span className="text-caption font-bold uppercase tracking-widest text-white/40">Perf</span>
        <button onClick={() => setVisible(false)} className="text-white/30 hover:text-white/70 text-caption">✕</button>
      </div>

      <div className="space-y-0.5">
        {metric("TTFB", ttfb, "ms", 200, 800)}
        {metric("FCP", fcp, "ms", 1000, 2500)}
        {metric("LCP", lcp, "ms", 2500, 4000)}
        {metric("DOM Ready", domReady, "ms", 1000, 3000)}
        {metric("Page Load", load, "ms", 2000, 5000)}
        {metric("JS Heap", jsHeap, "MB", 50, 150)}
        {metric("Renders", renderCount, "x", 20, 100)}
      </div>

      {slowFetches.length > 0 && (
        <div className="mt-2 border-t border-white/10 pt-2">
          <div className="text-caption font-bold uppercase tracking-widest text-white/40 mb-1">Slow Fetches (&gt;200ms)</div>
          {slowFetches.slice(-5).map((f, i) => (
            <div key={i} className="flex justify-between gap-1 text-caption">
              <span className="text-white/50 truncate">{f.url}</span>
              <span className="text-amber-400 shrink-0">{f.duration}ms</span>
            </div>
          ))}
        </div>
      )}

      <div className="mt-2 text-caption text-white/25 text-center">Ctrl+Shift+K to toggle</div>
    </div>
  );
}
