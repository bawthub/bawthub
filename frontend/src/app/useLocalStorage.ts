import { useState, useEffect } from "react";

export const useLocalStorage = <T>(
  key: string,
  defaultValue: T
): [T, React.Dispatch<React.SetStateAction<T>>] => {
  // Lazy initialiser reads localStorage exactly once on first render so we
  // don't need a synchronous useEffect → setState pair (which would trigger
  // a cascading render and the react-hooks/set-state-in-effect lint rule).
  const [value, setValue] = useState<T>(() => {
    if (typeof window === "undefined") return defaultValue;
    try {
      const saved = window.localStorage.getItem(key);
      return saved ? (JSON.parse(saved) as T) : defaultValue;
    } catch {
      return defaultValue;
    }
  });

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // Ignore quota / serialization errors — the value is still in memory.
    }
  }, [key, value]);

  return [value, setValue];
};
