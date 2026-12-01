/** Keep source locations useful to the owner, never raw messages/URLs/payloads. */
export function sanitizedCrashTrace(error: Error, componentStack?: string | null): string {
  const kind = /^(Error|TypeError|ReferenceError|SyntaxError|RangeError|URIError|EvalError)$/.test(error.name)
    ? error.name : "Error";
  const frames = (error.stack ?? "").split("\n").slice(1, 13).flatMap(line => {
    const name = line.match(/^\s*at\s+([\w$.<>]+)|^([\w$.<>]+)@/)?.slice(1).find(Boolean) ?? "anonymous";
    // Keep only a source basename and line/column; discard authority, path,
    // query/hash and any arbitrary payload masquerading as a stack line.
    const location = line.match(/\/([\w.-]+\.(?:[cm]?js|tsx?))(?::(\d+):(\d+)|\?[^)\s]*?:(\d+):(\d+))\)?$/);
    if (!location) return [];
    return [` at ${name} (${location[1]}:${location[2] ?? location[4]}:${location[3] ?? location[5]})`];
  });
  const components = (componentStack ?? "").split("\n").slice(0, 16).flatMap(line => {
    const name = line.match(/^\s*at\s+([\w$.<>]+)/)?.[1];
    return name ? [` at ${name.slice(0, 100)}`] : [];
  });
  return `${kind} (message omitted)\nSource stack:\n${frames.join("\n") || " unavailable"}\nComponent stack:\n${components.join("\n") || " unavailable"}`.slice(0, 3000);
}
