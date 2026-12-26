// node-postgres 8.x treats sslmode=prefer/require/verify-ca as verify-full, so a
// libpq-standard `sslmode=require` URL (also read by psycopg) fails against a
// self-signed server certificate. Opt node-pg into libpq semantics for those
// modes at each Node connection boundary; the shared DATABASE_URL keeps
// standard libpq parameters. Plain JS so .mjs scripts and TS share it.

/** @param {string} url @returns {string} */
export function nodePgConnectionString(url) {
  if (!url) return url;
  try {
    const parsed = new URL(url);
    const mode = parsed.searchParams.get("sslmode");
    if (
      mode &&
      ["prefer", "require", "verify-ca"].includes(mode) &&
      !parsed.searchParams.has("uselibpqcompat")
    ) {
      parsed.searchParams.set("uselibpqcompat", "true");
      return parsed.toString();
    }
  } catch {
    // Leave unparseable URLs to the driver's own error.
  }
  return url;
}
