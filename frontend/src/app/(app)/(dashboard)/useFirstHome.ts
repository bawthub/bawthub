import { useEffect, useState } from "react";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { readLastKnown, saveLastKnown } from "@/lib/lastKnown";
import { NAVIGATION_QUERY_KEY } from "@/lib/navigation/client";
import { usePreferences } from "@/lib/preferences";
import { TASK_HOME_QUERY_KEY } from "@/lib/taskHome";
import { useAppStore } from "@/lib/useAppStore";

/** A slow or unreachable server never keeps Home from showing. */
const LONGEST_MS = 1000;
const READS: readonly unknown[] = ["home", NAVIGATION_QUERY_KEY[0], TASK_HOME_QUERY_KEY[0]];

const isHomeRead = ({ queryKey }: { queryKey: readonly unknown[] }) => READS.includes(queryKey[0]);

/** True once `read` has been, or after LONGEST_MS, and from then on. */
export function useSettled(read: boolean): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), LONGEST_MS);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (settled || !read) return;
    // A tick later, so a list this answer switches on has started its read.
    const timer = setTimeout(() => setSettled(true), 0);
    return () => clearTimeout(timer);
  }, [settled, read]);
  return settled;
}

/**
 * True on the first Home this browser opens for a person, until its settings
 * and lists are read: nothing is remembered yet, so the sections would push
 * each other around. Every later Home starts from what was there last time.
 */
export function useFirstHome(needsRead: boolean): boolean {
  const user = useAppStore((state) => state.selectedUser);
  const client = useQueryClient();
  const { loading } = usePreferences();
  const reading = useIsFetching({ predicate: isHomeRead }) > 0;
  const [first] = useState(() => ({ user, visit: !readLastKnown<boolean>(user, "home") }));
  const read = needsRead && !loading && !reading;
  const settled = useSettled(read);
  // Reads slower than the longest wait still count; a failed one left nothing to start from.
  useEffect(() => {
    if (!first.visit || first.user !== user || !read) return;
    const timer = setTimeout(() => {
      if (!client.getQueryCache().findAll({ predicate: isHomeRead }).some(({ state }) => state.status === "error")) saveLastKnown(user, "home", true);
    }, 0);
    return () => clearTimeout(timer);
  }, [first, read, user, client]);
  return first.visit && !settled;
}
