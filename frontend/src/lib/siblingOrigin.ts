/**
 * First-party host check without hard-coded deployment hostnames: a host is a
 * sibling of the current one when it shares the current host's parent domain
 * (dev.example.com ↔ app.example.com ↔ example.com). Hosts without a parent
 * domain of at least two labels (localhost, example.com) only match themselves.
 */
function parentDomain(hostname: string): string | null {
  const labels = hostname.toLowerCase().split(".");
  return labels.length >= 3 ? labels.slice(1).join(".") : null;
}

export function isSiblingHost(hostname: string, currentHostname: string): boolean {
  const host = hostname.toLowerCase();
  const current = currentHostname.toLowerCase();
  if (host === current) return true;
  const parent = parentDomain(current);
  return parent !== null && (host === parent || host.endsWith(`.${parent}`));
}

/** Same scheme and a sibling host (ports must match exactly when set). */
export function isSiblingOrigin(url: URL, current: URL): boolean {
  if (url.protocol !== current.protocol) return false;
  if (url.host === current.host) return true;
  return url.port === current.port && isSiblingHost(url.hostname, current.hostname);
}
