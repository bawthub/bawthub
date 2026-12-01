/**
 * The only path from BawtHub to the Unraid GraphQL API (TASK-1662).
 *
 * BawtHub's Unraid integration is read-only. Two independent layers keep
 * it that way:
 *   1. Callers pick a query by NAME from the frozen `UNRAID_QUERIES` table.
 *      No caller-supplied document text can reach Unraid.
 *   2. Before any network call, the chosen document must lex as a pure
 *      `query` operation. Mutations, subscriptions and anything
 *      unrecognised are refused (fail closed).
 * The ratchet in unraidGraphql.test.ts keeps a second fetch to
 * `/graphql` and a passthrough route from coming back.
 */

import { UNRAID_NOT_CONFIGURED, type UnraidConfig } from "./unraidConfig";

export const UNRAID_QUERIES = Object.freeze({
  containersSync: `
    query UnraidContainers {
      docker {
        containers {
          id
          names
          state
          status
          image
          labels
          networkSettings
          autoStart
          ports {
            publicPort
            privatePort
            type
            ip
          }
        }
      }
    }
  `,
  info: `
    query UnraidInfo {
      info {
        os {
          platform
          distro
          release
          uptime
          hostname
        }
        cpu {
          manufacturer
          brand
          cores
          threads
        }
        memory {
          layout {
            size
            formFactor
            type
          }
        }
      }
    }
  `,
  infoFallback: `
    query UnraidInfoFallback {
      info {
        os {
          platform
          distro
          release
          uptime
        }
      }
    }
  `,
  array: `
    query UnraidArray {
      array {
        state
        disks {
          name
          status
          device
          size
          temp
          type
          numReads
          numWrites
          numErrors
        }
        boot {
          name
          size
          status
          device
          type
        }
      }
    }
  `,
  arrayStateOnly: `
    query UnraidArrayStateOnly {
      array {
        state
      }
    }
  `,
  shares: `
    query UnraidShares {
      shares {
        name
        size
        free
        used
        color
        cache
        comment
      }
    }
  `,
  docker: `
    query UnraidDocker {
      docker {
        containers {
          id
          names
          state
          status
          autoStart
        }
      }
    }
  `,
} as const);

export type UnraidQueryName = keyof typeof UNRAID_QUERIES;

export class UnraidQueryRefused extends Error {
  constructor(reason: string) {
    super(`Unraid query refused: ${reason}`);
    this.name = "UnraidQueryRefused";
  }
}

/**
 * Lexical guard: accept only a document of exactly one named `query`
 * operation with plain selection sets. No strings, variables, directives or
 * fragments are allowed, so no keyword can hide inside a literal.
 */
export function assertReadOnlyDocument(document: string): void {
  if (/[#"'$@]/.test(document)) {
    throw new UnraidQueryRefused("unsupported token");
  }
  if (/\b(mutation|subscription|fragment)\b/i.test(document)) {
    throw new UnraidQueryRefused("not a read-only query");
  }
  const tokens = document.match(/[A-Za-z_][A-Za-z0-9_]*|[{}()]|\S/g) ?? [];
  if (tokens.length === 0) throw new UnraidQueryRefused("empty document");
  let depth = 0;
  let operations = 0;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (depth === 0) {
      // Top level: exactly `query <Name> {`.
      if (token !== "query" || !/^[A-Za-z_]\w*$/.test(tokens[i + 1] ?? "") ||
          tokens[i + 2] !== "{") {
        throw new UnraidQueryRefused("not a read-only query");
      }
      operations++;
      i += 2;
      depth = 1;
      continue;
    }
    if (token === "{") depth++;
    else if (token === "}") depth--;
    else if (!/^[A-Za-z_]\w*$/.test(token)) {
      throw new UnraidQueryRefused("unsupported token");
    }
  }
  if (depth !== 0) {
    throw new UnraidQueryRefused("unbalanced document");
  }
  if (operations !== 1) {
    throw new UnraidQueryRefused("exactly one operation required");
  }
}

export interface UnraidQueryResponse {
  ok: boolean;
  status: number;
  payload: {
    data?: unknown;
    errors?: Array<{ message?: string }>;
    error?: string;
  } | null;
}

/** A hung Unraid API fails fast instead of waiting undici's ~5 minute default (TASK-2211). */
export const UNRAID_FETCH_TIMEOUT_MS = 10_000;

export async function runUnraidQuery(
  config: UnraidConfig,
  name: UnraidQueryName,
  opts: { timeoutMs?: number } = {},
): Promise<UnraidQueryResponse> {
  if (!Object.prototype.hasOwnProperty.call(UNRAID_QUERIES, name)) {
    throw new UnraidQueryRefused("unknown query");
  }
  const query = UNRAID_QUERIES[name];
  assertReadOnlyDocument(query);
  if (!config.apiKey) {
    throw new Error(UNRAID_NOT_CONFIGURED);
  }
  const timeoutMs = opts.timeoutMs ?? UNRAID_FETCH_TIMEOUT_MS;
  // One signal covers both the response headers and the body read.
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(`${config.url}/graphql`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": config.apiKey,
      },
      body: JSON.stringify({ query }),
      cache: "no-store",
      signal,
    });
    const payload = (await response.json().catch(() => null)) as
      UnraidQueryResponse["payload"];
    return { ok: response.ok, status: response.status, payload };
  } catch (error) {
    if (signal.aborted) {
      throw new Error(`Unraid API did not respond within ${timeoutMs / 1000} s`, { cause: error });
    }
    throw error;
  }
}
