/** Uncached GET for the settings pages; a non-2xx throws the body text or status. */
export async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(text || `${url} failed (${res.status})`);
  }
  return (await res.json()) as T;
}
