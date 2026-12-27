/**
 * What the API answers when a route throws: JSON with a sentence, never a bare
 * "Internal Server Error". A database error that the request caused is a 4xx;
 * its own text is only logged, because it can name the database host.
 */

import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";

const DATABASE_REPLIES: Record<string, readonly [ContentfulStatusCode, string]> = {
  P2000: [400, "A value is too long for its field"],
  P2003: [409, "This refers to a record that doesn't exist, or that others still use"],
  P2025: [404, "Not found"],
};

interface DatabaseError {
  name?: unknown;
  code?: unknown;
  meta?: { driverAdapterError?: { cause?: { constraint?: { index?: unknown } } } };
}

function databaseReply(error: DatabaseError): readonly [ContentfulStatusCode, string] | undefined {
  if (error.name !== "PrismaClientKnownRequestError") return undefined;
  if (error.code !== "P2002") return DATABASE_REPLIES[String(error.code)];
  // Prisma names a unique index after its table and columns: AgentProject_name_key.
  const index = String(error.meta?.driverAdapterError?.cause?.constraint?.index ?? "");
  const columns = /^[A-Z][A-Za-z]*_(.+)_key$/.exec(index)?.[1].split("_").join(" and ");
  return [409, `Another record already has that ${columns ?? "value"}`];
}

/** Whether the route failed because the body it read isn't JSON. */
async function unreadableBody(c: Context, error: unknown): Promise<boolean> {
  // Hono keeps the body a route read; one nobody read isn't the cause.
  if (!(error instanceof SyntaxError) || !("text" in c.req.bodyCache)) return false;
  try {
    JSON.parse(await c.req.text());
    return false;
  } catch {
    return true;
  }
}

export async function errorReply(error: Error, c: Context): Promise<Response> {
  if (error instanceof HTTPException) return error.getResponse();
  if (await unreadableBody(c, error)) return c.json({ error: "The request body is not valid JSON" }, 400);
  const where = `${c.req.method} ${c.req.path}`;
  const known = databaseReply(error);
  if (known) {
    console.warn(`[${where}]`, error);
    return c.json({ error: known[1] }, known[0]);
  }
  console.error(`[${where}]`, error);
  return c.json({ error: "Something went wrong on the server; its log says what" }, 500);
}
