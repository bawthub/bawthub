/** Test only: import before a persisted store so it finds this storage when it loads. */
export const saved = new Map<string, string>();
Object.defineProperty(globalThis, "localStorage", { configurable: true, writable: true, value: {
  getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => void saved.set(key, value),
  removeItem: (key: string) => void saved.delete(key),
} });
