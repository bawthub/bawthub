"use client";

import { findNavigationDestination } from "@/lib/navigation/catalog";
import { usePathname } from "@/lib/routing";
import { approvalTitlePrefix } from "./notifications/pendingApprovals";
import { usePendingApprovalCount } from "./notifications/PendingApprovalsSync";

const APP_NAME = "BawtHub";

function normalizePath(pathname: string): string {
  if (!pathname) return "/";
  const trimmed = pathname.endsWith("/") && pathname !== "/" ? pathname.slice(0, -1) : pathname;
  return trimmed || "/";
}

function titleCaseSegment(segment: string): string {
  return segment
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function getPageName(pathname: string): string {
  const normalized = normalizePath(pathname);
  const destination = findNavigationDestination(normalized);
  if (destination) return destination.title;
  const segments = normalized.split("/").filter(Boolean).map(titleCaseSegment);
  return segments.length > 0 ? segments.join(" - ") : "Home";
}

function getDocumentTitle(pathname: string): string {
  return `${getPageName(pathname)} | ${APP_NAME}`;
}

export default function PageTitle() {
  const pathname = usePathname();
  const p = pathname ?? "/";
  // TASK-1363: a pending approval stays visible from another tab.
  const docTitle = `${approvalTitlePrefix(usePendingApprovalCount())}${getDocumentTitle(p)}`;

  // React 19 hoists <title> into <head> automatically. The stable branded
  // favicon is declared in index.html; route-specific colored dots made the
  // browser tab disagree with the installed app icon.
  return <title>{docTitle}</title>;
}
