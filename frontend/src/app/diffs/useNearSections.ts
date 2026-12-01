"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

/**
 * Tracks which document sections are within ~1.5 viewports of the scroll root.
 * One shared IntersectionObserver; state changes only when membership changes.
 */
export function useNearSections(scrollRef: RefObject<HTMLElement | null>, rootMargin = "150% 0px") {
  const [near, setNear] = useState<ReadonlySet<string>>(() => new Set());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const elements = useRef(new Map<string, HTMLElement>());
  const idsByElement = useRef(new WeakMap<Element, string>());

  useEffect(() => {
    const root = scrollRef.current;
    if (!root) return;
    const observer = new IntersectionObserver((records) => {
      setNear((current) => {
        let next: Set<string> | null = null;
        for (const record of records) {
          const id = idsByElement.current.get(record.target);
          if (!id) continue;
          const has = (next ?? current).has(id);
          if (record.isIntersecting === has) continue;
          next ??= new Set(current);
          if (record.isIntersecting) next.add(id); else next.delete(id);
        }
        return next ?? current;
      });
    }, { root, rootMargin });
    observerRef.current = observer;
    for (const element of elements.current.values()) observer.observe(element);
    return () => {
      observer.disconnect();
      observerRef.current = null;
    };
  }, [rootMargin, scrollRef]);

  const observe = useCallback((id: string, element: HTMLElement | null) => {
    const previous = elements.current.get(id);
    if (previous && previous !== element) {
      observerRef.current?.unobserve(previous);
      elements.current.delete(id);
    }
    if (element) {
      elements.current.set(id, element);
      idsByElement.current.set(element, id);
      observerRef.current?.observe(element);
    }
  }, []);

  return { near, observe };
}
