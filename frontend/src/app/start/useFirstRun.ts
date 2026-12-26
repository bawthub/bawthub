"use client";

import { useQuery } from "@tanstack/react-query";
import { fetchFirstRun } from "@/lib/firstRun";

/** What setup chose and what the installer found. Neither changes while the app is open. */
export function useFirstRun() {
  return useQuery({ queryKey: ["first-run"], queryFn: fetchFirstRun, staleTime: Infinity });
}
