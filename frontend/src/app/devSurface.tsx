/** The dev surface's hostname, or null on production and other installs. */
export function getDevHost(): string | null {
  if (typeof window === "undefined") return null;
  const host = window.location.hostname;
  return /^dev\.bawthub\.com$/i.test(host) ? host : null;
}

/**
 * "DEV" tag pinned to the Home pill of the shared menu bar, so every page
 * (and the Android WebView, which has no URL bar) shows which surface it is.
 */
export function DevSurfaceBadge() {
  const host = getDevHost();
  if (!host) return null;
  return (
    <span className="pointer-events-none absolute -bottom-[4px] left-1/2 z-10 -translate-x-1/2">
      <span
        data-testid="dev-surface-badge"
        aria-label={`Dev · ${host}`}
        title={`Dev · ${host}`}
        className="flex h-[15px] items-center rounded-full bg-emerald-500 px-[5px] text-caption font-bold uppercase leading-none tracking-[0.12em] text-black shadow-[0_1px_2px_rgba(0,0,0,0.4)]"
      >
        Dev
      </span>
    </span>
  );
}
