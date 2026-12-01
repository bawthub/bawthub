/**
 * TASK-2375: passive app policy first. No default-src or img-src: external
 * images retain their existing behavior. Enforcement is an explicit operator
 * rollout after normal-use reports, never a timer or automatic promotion.
 */
export type CspMode = "report" | "enforce";
// /api/clog is already frontend-owned on dev, production and house ingress.
// A new /api/security prefix would fall through to the separate backend.
export const CSP_REPORT_PATH = "/api/clog/csp-reports";

export function cspMode(env: Record<string, string | undefined> = process.env): CspMode {
  return env.BAWTHUB_CSP_MODE === "enforce" ? "enforce" : "report";
}

export function appCspHeaders(mode: CspMode): Record<string, string> {
  const policy = [
    "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: https://cdn.jsdelivr.net",
    "style-src 'self' 'unsafe-inline' https:",
    "font-src 'self' data: https:",
    "connect-src 'self' https: wss:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
    `report-uri ${CSP_REPORT_PATH}`,
  ].join("; ");
  return { [mode === "report" ? "Content-Security-Policy-Report-Only" : "Content-Security-Policy"]: policy };
}

export function mimeEssence(contentType: string): string {
  return contentType.split(";", 1)[0].trim().toLowerCase();
}

/** Defense in depth for files, not an app-document policy. PDF must keep its
 * browser viewer: an empty sandbox disables that viewer in Chromium. */
export function passthroughSafetyHeaders(contentType: string): Record<string, string> {
  return {
    "X-Content-Type-Options": "nosniff",
    ...(mimeEssence(contentType) === "application/pdf"
      ? {}
      : { "Content-Security-Policy": "sandbox" }),
  };
}
