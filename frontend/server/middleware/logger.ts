/**
 * Request logging middleware (TASK-2225 standard log format).
 *
 * One logfmt line per request:
 *   2026-11-14T04:21:23.582Z INFO hono http method=GET path=/api/x status=200 ms=4.1 req=<id>
 *
 * - UTC with milliseconds, level by status (5xx ERROR, 4xx WARN, else INFO).
 * - A read the browser cancelled is status=499 INFO, as Traefik logs it, not the
 *   502-504 its route answered to nobody (TASK-5149).
 * - Successful requests to polling/health paths and static assets are not logged;
 *   their failures still are.
 * - Every request gets a request id (an incoming X-Request-ID is honoured), stored
 *   in requestIdStore and echoed in the X-Request-ID response header so
 *   proxies can forward it upstream.
 * - No colour codes unless stdout is a TTY.
 */

import { requestIdStore } from "../lib/requestIdStore";
import { randomUUID } from "node:crypto";
import type { Context, Next } from "hono";

const STATIC_RE = /\.(js|css|map|woff2?|ttf|eot|svg|png|jpg|ico|wasm)$/;

/** Paths the UI or health checkers poll constantly; logged only when they fail. */
const QUIET_PATHS: RegExp[] = [
  /^\/api\/health(\/|$)/,
  /^\/api\/system\/(health|freeze)$/,
  /^\/api\/notifications$/,
  /^\/api\/tasks\/tasks$/,
  /^\/api\/chat\/(bots|pending-questions|approvals)$/,
  /^\/api\/bot-colors$/,
  /^\/api\/chat\/turn-logs\//,
  /^\/api\/chat\/proxy\/v1\/(tool-approval-requests|tool-approval-policies|ops\/(jobs|jobs\/live|operations|holds))$/,
];

const REQ_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const useColor = Boolean(process.stdout.isTTY);

export function isQuietPath(path: string): boolean {
  return STATIC_RE.test(path) || QUIET_PATHS.some((re) => re.test(path));
}

export function resolveRequestId(incoming: string | undefined): string {
  return incoming && REQ_ID_RE.test(incoming) ? incoming : randomUUID();
}

function fmtValue(v: string): string {
  return /[\s"=]/.test(v) ? JSON.stringify(v) : v;
}

export function formatRequestLine(
  method: string,
  path: string,
  status: number,
  ms: number,
  req: string,
  now: Date = new Date(),
): string {
  const level = status >= 500 ? "ERROR" : status >= 400 && status !== 499 ? "WARN" : "INFO";
  const lvl = useColor ? `${{ ERROR: "\x1b[31m", WARN: "\x1b[33m", INFO: "\x1b[32m" }[level]}${level}\x1b[0m` : level;
  return `${now.toISOString()} ${lvl} hono http method=${method} path=${fmtValue(path)} status=${status} ms=${ms.toFixed(1)} req=${req}`;
}

export async function requestLogger(c: Context, next: Next) {
  const path = c.req.path;
  const requestId = resolveRequestId(c.req.header("x-request-id"));
  const start = performance.now();

  await requestIdStore.run(requestId, next);

  const method = c.req.method;
  const read = method === "GET" || method === "HEAD";
  // llmFetch stops a read when the browser leaves, and the route then answers 502-504.
  const cancelled = read && c.req.raw.signal.aborted && c.res.status >= 502 && c.res.status <= 504;
  const status = cancelled ? 499 : c.res.status;
  try {
    c.header("X-Request-ID", requestId);
  } catch {
    // Immutable response headers (e.g. some proxied/streamed responses); id still logged.
  }
  if (status < 400 && read && isQuietPath(path)) return;
  console.log(formatRequestLine(method, path, status, performance.now() - start, requestId));
}
