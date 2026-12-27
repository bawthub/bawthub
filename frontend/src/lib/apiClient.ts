import { RequestError } from "./requestError";

/**
 * How the SPA calls our own JSON routes. One request, one error: a refusal
 * throws an {@link ApiError} carrying the server's own sentence, its status and
 * its code, so no caller parses an error body itself.
 *
 * - `requestJson(url, init, "Save failed")`: send, return the body.
 * - `readJson(response, "Save failed")`: the same for a response in hand.
 * - `apiError(response, "Save failed")`: only the error, when the body is not JSON
 *   (audio, a file) or the caller handles one status itself.
 *
 * The last argument is the words used when the server gave none; the status is
 * added to them.
 */

export interface ApiErrorShape {
  error?: unknown;
  detail?: unknown;
  message?: unknown;
  code?: unknown;
}

/** A failed request; `status`, `code` and the raw `detail` let callers branch on typed errors. */
export class ApiError extends RequestError {
  /** `code` is the body's own; without one, a typed detail's `code` is used. */
  constructor(message: string, status: number, readonly detail: unknown, code?: unknown) {
    const named = code ?? (detail as { code?: unknown } | null | undefined)?.code;
    super(message, status, typeof named === "string" ? named : null);
    this.name = "ApiError";
  }
}

/** Shown when a request never got an answer, instead of the browser's own words. */
export const UNREACHABLE = "Couldn't reach BawtHub. Check your connection and try again.";
/**
 * A request to our own API that got no answer, in words. The global fetch wrapper
 * throws it in place of the browser's TypeError ("Failed to fetch"), which stays its
 * `cause`; it is still a TypeError, so callers that tell "no answer" apart that way work.
 */
export class UnreachableError extends TypeError {
  constructor(cause: unknown) { super(UNREACHABLE, { cause }); }
}
/** Why a read failed, in words. fetch reports no connection as a TypeError ("Failed to fetch"). */
export function failureText(error: unknown): string | null {
  if (error instanceof TypeError) return UNREACHABLE;
  return error instanceof Error ? error.message : null;
}

function readable(raw: unknown): string | null {
  if (typeof raw === "string") return raw.trim() || null;
  if (Array.isArray(raw)) {
    const messages = raw.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const issue = item as { loc?: unknown; msg?: unknown };
      if (typeof issue.msg !== "string") return [];
      const field = Array.isArray(issue.loc)
        ? issue.loc.filter((part) => part !== "body").join(" → ")
        : "";
      return [field ? `${field}: ${issue.msg}` : issue.msg];
    });
    if (messages.length) return messages.join("; ");
  }
  // A typed detail object ({code, message, ...}) carries its own readable message.
  if (raw && typeof raw === "object" && typeof (raw as { message?: unknown }).message === "string") {
    return (raw as { message: string }).message;
  }
  return raw ? JSON.stringify(raw) : null;
}

/** `model_not_found` or `unavailable`: a name for programs, shown only when there is no sentence. */
const BARE_CODE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;

/** The sentence to show for an error body, whichever of our routes sent it. */
export function formatApiError(payload: ApiErrorShape | null | undefined, status: number, fallback = "Request failed"): string {
  const said = [payload?.detail, payload?.error, payload?.message].map(readable).filter((text) => text !== null);
  return said.find((text) => !BARE_CODE.test(text)) ?? said[0] ?? `${fallback} (${status})`;
}

/** The error for a body already read, for example a 200 that says `ok: false`. */
export function apiErrorFrom(payload: ApiErrorShape | null | undefined, status: number, fallback?: string): ApiError {
  return new ApiError(formatApiError(payload, status, fallback), status, payload?.detail ?? payload?.error, payload?.code);
}

/** Longer plain text is a log or a proxy's page, not a message. */
const MAX_TEXT_ERROR = 300;

/** The error shape in a refused reply's text; `{}` when it holds no message. */
export function errorBody(text: string): ApiErrorShape {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    if (typeof parsed === "string") return { detail: parsed };
  } catch {
    if (text.length <= MAX_TEXT_ERROR && !text.trimStart().startsWith("<")) return { detail: text };
  }
  return {};
}

/** Read a refused response into its error. */
export async function apiError(response: Response, fallback?: string): Promise<ApiError> {
  return apiErrorFrom(errorBody(await response.text().catch(() => "")), response.status, fallback);
}

/**
 * The JSON body, or the refusal thrown. An empty success reads as `{}`. A reply
 * cut off while downloading, or one that isn't JSON, throws: passing it on as
 * `{}` would cache a failure as data.
 */
export async function readJson<T>(response: Response, fallback?: string): Promise<T> {
  // 5xx surfacing is handled centrally by installGlobalFetchNotifier (it wraps
  // window.fetch), so no notify() here: this just throws for the caller.
  if (!response.ok) throw await apiError(response, fallback);
  const text = await response.text();
  if (!text.trim()) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw apiErrorFrom(null, response.status, fallback);
  }
}

/** The shared JSON fetch for our own routes; failures throw {@link ApiError}. */
export async function requestJson<T>(input: string, init?: RequestInit, fallback?: string): Promise<T> {
  const headers = new Headers(init?.headers);
  // Only a JSON text body is labelled as one: a form sets its own type, and a
  // bodyless read of another origin (the voice server) must stay a simple request.
  if (typeof init?.body === "string" && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return readJson<T>(await fetch(input, { cache: "no-store", ...init, headers }), fallback);
}
