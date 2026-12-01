"use client";

import { createPortal } from "react-dom";
import { ShieldAlert } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import ProviderAccountsPanel from "./ProviderConnections";
import { formatTimeUntil, useProviderHealth } from "./useProviders";

/**
 * Global credential-health chip (TASK-637) — lives in the app nav capsule.
 *
 * Renders NOTHING while every provider credential is healthy (zero noise).
 * When a credential is expiring (refresh failing, token still valid) it shows
 * an amber chip with the time remaining; when broken, a red chip. Clicking
 * opens a popover with the affected providers and the shared reconnect flow
 * (ProviderAccountsPanel — same code path as the models admin / quota pages).
 */
export default function ProviderHealthIndicator(): React.ReactElement | null {
  const { problems, worst, refresh } = useProviderHealth();
  // Cross-component refresh requests (e.g. after a reconnect). The nav chip is
  // always mounted, so it is the one listener.
  useEffect(() => {
    const onRefresh = () => void refresh();
    window.addEventListener("providers:health-refresh", onRefresh);
    return () => window.removeEventListener("providers:health-refresh", onRefresh);
  }, [refresh]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<{ top: number; left: number; width: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const update = () => {
      if (!buttonRef.current) return;
      const rect = buttonRef.current.getBoundingClientRect();
      const width = 340;
      const left = Math.min(rect.right - width, window.innerWidth - width - 8);
      setPosition({ top: rect.bottom + 8, left: Math.max(8, left), width });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [open]);

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (buttonRef.current?.contains(target)) return;
      if (panelRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  if (!worst) return null;

  // Soonest hard deadline among the problems — the number that matters.
  const soonest = problems
    .map((p) => p.expires_at)
    .filter((e): e is number => !!e && e > now)
    .sort((a, b) => a - b)[0];
  const countdown = formatTimeUntil(soonest ?? null);
  const broken = worst === "broken";

  return (
    <div className="relative inline-flex flex-shrink-0 items-center justify-center">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={
          broken
            ? "relative inline-flex h-7 items-center gap-1 rounded-xl border border-red-400/40 bg-red-400/10 px-1.5 text-red-300 transition-all hover:bg-red-400/20"
            : "relative inline-flex h-7 items-center gap-1 rounded-xl border border-amber-400/40 bg-amber-400/10 px-1.5 text-amber-300 transition-all hover:bg-amber-400/20"
        }
        aria-label={broken ? "Provider credential broken" : "Provider credential expiring"}
        title={problems.map((p) => `${p.label}: ${p.detail ?? p.state}`).join("\n")}
      >
        <ShieldAlert className="h-4 w-4" />
        {!broken && countdown && (
          <span className="text-caption font-semibold tabular-nums">{countdown}</span>
        )}
      </button>

      {open && position && typeof document !== "undefined"
        ? createPortal(
            <div
              ref={panelRef}
              className="fixed z-[220] rounded-xl border border-cyan-200/20 p-2 text-caption text-white/85 shadow-xl backdrop-blur-xl"
              style={{
                top: `${position.top}px`,
                left: `${position.left}px`,
                width: `${position.width}px`,
                background:
                  "radial-gradient(120% 180% at 20% 0%, rgba(56,189,248,0.08), transparent 36%), linear-gradient(180deg, rgba(5,5,15,0.96) 0%, rgba(16,8,42,0.86) 100%)",
                boxShadow:
                  "inset 0 1px 0 rgba(255,255,255,0.08), inset 0 0 0 1px rgba(15,23,42,0.64), 0 16px 36px rgba(2,6,23,0.52)",
              }}
            >
              <div className="mb-1.5 px-1 text-caption font-semibold uppercase tracking-[0.12em] text-white/55">
                Credential health
              </div>
              <div className="mb-2 space-y-1 px-1">
                {problems.map((p) => (
                  <div key={p.id} className="text-caption leading-snug">
                    <span className={p.state === "broken" ? "font-medium text-red-300" : "font-medium text-amber-300"}>
                      {p.label}
                    </span>{" "}
                    <span className="text-white/60">{p.detail ?? p.state}</span>
                    {p.state === "warning" && p.expires_at && (
                      <span className="text-white/40"> · {formatTimeUntil(p.expires_at) ?? "moments"} left</span>
                    )}
                  </div>
                ))}
              </div>
              <ProviderAccountsPanel
                only={problems.map((p) => p.id)}
                className="max-h-80 overflow-y-auto"
              />
              <button
                type="button"
                onClick={() => void refresh()}
                className="mt-1.5 min-h-9 px-1 text-caption text-white/40 transition-colors hover:text-white/70"
              >
                re-check now
              </button>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
