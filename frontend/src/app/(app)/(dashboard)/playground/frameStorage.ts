/**
 * What a Playground page gets for `localStorage` and `sessionStorage`
 * (TASK-4926). Its frame has no origin, so the browser's own throw. This one
 * starts with what the page saved before and tells the viewer about each
 * change; the viewer saves it (savedPage.ts). `sessionStorage` lasts as long as
 * the page is open.
 *
 * Sent into the frame as source text, so it can't use anything outside itself.
 */

/** A key and its value, or null once it is removed. */
export type SavedChange = [key: string, value: string | null];

export type FrameStorageConfig = {
  saved: [key: string, value: string][];
  limit: number;
  ready: string;
  save: string;
  changed: string;
};

export function frameStorage(config: FrameStorageConfig) {
  const viewer = window.parent;
  const make = (saved: [string, string][], say: (key: string, value: string | null) => void) => {
    const values = new Map(saved);
    let size = 0;
    values.forEach((value, key) => { size += key.length + value.length; });
    const write = (key: string, value: string | null) => {
      const old = values.get(key);
      size += (value === null ? 0 : key.length + value.length) - (old === undefined ? 0 : key.length + old.length);
      if (value === null) values.delete(key);
      else values.set(key, value);
    };
    // Half an emoji can't be sent as text.
    const words = (value: unknown) => {
      const text = String(value) as string & { toWellFormed?: () => string };
      return text.toWellFormed ? text.toWellFormed() : text;
    };
    const set = (name: unknown, next: unknown) => {
      const key = words(name);
      const value = words(next);
      const old = values.get(key);
      if (old === value) return;
      const grown = key.length + value.length - (old === undefined ? 0 : key.length + old.length);
      if (grown > 0 && size + grown > config.limit) {
        throw new DOMException("This page has no room left to save.", "QuotaExceededError");
      }
      write(key, value);
      say(key, value);
    };
    const remove = (name: unknown) => {
      const key = words(name);
      if (!values.has(key)) return;
      write(key, null);
      say(key, null);
    };
    const methods = {
      get length() { return values.size; },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem: (key: unknown) => values.get(words(key)) ?? null,
      setItem: set,
      removeItem: remove,
      clear: () => { [...values.keys()].forEach(remove); },
    };
    // Pages also write `localStorage.name = …`, and list it with Object.keys.
    const store = new Proxy(Object.create(methods) as Record<string, unknown>, {
      get: (target, key) => (key in target || typeof key === "symbol" ? Reflect.get(target, key) : values.get(key)),
      set: (_target, key, value) => { if (typeof key === "string") set(key, value); return true; },
      has: (target, key) => key in target || (typeof key === "string" && values.has(key)),
      deleteProperty: (_target, key) => { if (typeof key === "string") remove(key); return true; },
      ownKeys: () => [...values.keys()],
      getOwnPropertyDescriptor: (_target, key) => {
        const value = typeof key === "string" ? values.get(key) : undefined;
        return value === undefined ? undefined : { value, writable: true, enumerable: true, configurable: true };
      },
    });
    return { store, values, write };
  };

  // Each change is numbered, so a change from elsewhere that the viewer sent
  // before it heard of this one can't undo it here.
  let count = 0;
  const wrote = new Map<string, number>();
  const local = make(config.saved, (key, value) => {
    wrote.set(key, ++count);
    viewer.postMessage({ type: config.save, key, value, count }, "*");
  });
  const session = make([], () => undefined);
  Object.defineProperty(window, "localStorage", { configurable: true, enumerable: true, get: () => local.store });
  Object.defineProperty(window, "sessionStorage", { configurable: true, enumerable: true, get: () => session.store });

  window.addEventListener("message", (event) => {
    const data = event.data as { type?: unknown; changes: SavedChange[]; whole?: boolean; heard: number } | null;
    if (event.source !== viewer || data?.type !== config.changed) return;
    const fresh: { key: string; oldValue: string | null; newValue: string | null }[] = [];
    const gone = data.whole ? [...local.values.keys()].filter((key) => !data.changes.some(([name]) => name === key)) : [];
    for (const [key, newValue] of [...data.changes, ...gone.map((key): SavedChange => [key, null])]) {
      const oldValue = local.values.get(key) ?? null;
      if ((wrote.get(key) ?? 0) > data.heard || oldValue === newValue) continue;
      local.write(key, newValue);
      fresh.push({ key, oldValue, newValue });
    }
    // As a browser tells a page that another window changed what it saved.
    for (const change of fresh) window.dispatchEvent(new StorageEvent("storage", Object.assign(change, { url: location.href })));
  });
  viewer.postMessage({ type: config.ready }, "*");
}
