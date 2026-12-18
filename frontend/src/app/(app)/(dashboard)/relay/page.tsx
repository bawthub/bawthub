"use client";

import { useEffect } from "react";
import { useRouter } from "@/lib/routing";

/**
 * Relay has moved under Tasks. Redirect anyone with a stale bookmark.
 */
export default function RelayRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/tasks/relay");
  }, [router]);
  return null;
}
