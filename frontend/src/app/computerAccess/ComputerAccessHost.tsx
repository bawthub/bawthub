"use client";

import { useEffect, useRef } from "react";
import { useApprovalModalStore } from "@/app/chat/useApprovalModalStore";
import { usePreference, usePreferences } from "@/lib/preferences";
import { ACCOUNT_PREF_KEYS } from "@/lib/prefKeys";
import ComputerAccessPopup from "./ComputerAccessPopup";
import { openAccessPopup } from "./popupStore";
import { useAccessState } from "./useAccessState";

/**
 * The popup on every page. It comes up by itself for an admin while nobody has
 * decided: when the first bot asks, or on an install where access was already
 * on. Closed once, it stays closed on all their devices, and the row on Home
 * keeps the question.
 */
export default function ComputerAccessHost() {
  const { access, kind, waiting } = useAccessState();
  const { loading } = usePreferences();
  const [asked, setAsked] = usePreference(ACCOUNT_PREF_KEYS.computerAccessAsked, false);
  const approving = useApprovalModalStore((state) => state.open !== null);
  const due = access?.canManage === true && !loading && !asked && !approving
    && (kind === "legacy" || (kind === "fresh" && waiting.length > 0));
  // Once a page load at most, even if saving that it asked fails.
  const shown = useRef(false);
  useEffect(() => {
    if (!due || !kind || shown.current) return;
    shown.current = true;
    openAccessPopup("ask", kind, true);
  }, [due, kind]);
  return <ComputerAccessPopup onClosed={(popup) => { if (popup.auto) setAsked(true); }} />;
}
