"use client";

import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { onAppEvent } from "./appEvents";
import { comingUpKey, parseComingUpChanged, type ComingUp } from "./comingUp";

/**
 * Writes each `coming_up_changed` list into the cache. Mounted for the whole app
 * (AppEventStream), not by Home: a report is opened, or a reminder set, on
 * another page, and Home must be right the moment the person goes back to it.
 */
export function useComingUpChanges(user: string): void {
  const qc = useQueryClient();
  useEffect(() => onAppEvent("app:coming-up-changed", (detail) => {
    const changed = parseComingUpChanged(detail);
    if (!changed || changed.user_id !== user.toLowerCase()) return;
    qc.setQueryData<ComingUp>(comingUpKey(user), (current) => current && current.at > changed.at ? current : changed);
  }), [qc, user]);
}
