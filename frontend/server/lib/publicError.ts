/**
 * Caller-visible error text that never carries database driver text (TASK-1611).
 *
 * A Prisma/pg connection error names the DB host, port and user. Route catch
 * blocks that answer with an error's message use `publicErrorText`: a driver
 * error anywhere in the `cause` chain is logged in full and replaced by
 * generic text plus its type; any other error keeps its message, which the
 * route's own domain code wrote for the caller.
 */

const DRIVER_ERROR_NAMES = new Set(["DriverAdapterError", "DatabaseError"]);

function isDriverError(value: object): boolean {
  const name = (value as { name?: unknown }).name;
  const ctor = (value as { constructor?: { name?: unknown } }).constructor?.name;
  return (typeof name === "string" && (name.startsWith("PrismaClient") || DRIVER_ERROR_NAMES.has(name)))
    || (typeof ctor === "string" && (ctor.startsWith("PrismaClient") || DRIVER_ERROR_NAMES.has(ctor)))
    || "clientVersion" in value; // every Prisma client error carries it
}

export function namesDatabase(error: unknown): boolean {
  const seen = new Set<object>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    if (isDriverError(current)) return true;
    seen.add(current);
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

function typeName(error: unknown): string {
  return error instanceof Error ? error.name || error.constructor.name : typeof error;
}

export function publicErrorText(error: unknown, context: string, fallback: string, generic = "Internal error"): string {
  if (namesDatabase(error)) {
    console.error(`[${context}]`, error);
    return `${generic} (${typeName(error)}); see the server log`;
  }
  return error instanceof Error ? error.message : fallback;
}
