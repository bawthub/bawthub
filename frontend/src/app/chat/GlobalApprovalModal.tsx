"use client";

import { PopupShell } from "@/lib/ui/PopupShell";
import { X, ShieldAlert } from "lucide-react";
import dynamic from "@/lib/lazyImport";
import { useApprovalModalStore } from "./useApprovalModalStore";
import { usePendingApprovalsHydration } from "./usePendingApprovalsHydration";
import { useApprovalBackStep, useApprovalLink } from "./useApprovalLink";
import { useChatStore } from "./useChatStore";
import { baseToolName } from "./approvalSummary";
import ApprovalLoading from "./ApprovalLoading";

const ApprovalCard = dynamic(async () => ({ default: (await import("./ApprovalCard")).ApprovalCard }), {
  preload: true,
  loading: ApprovalLoading,
});
const DecidedApproval = dynamic(() => import("./DecidedApproval"), { loading: ApprovalLoading });

/**
 * App-root singleton (TASK-305) that pops the shared <ApprovalCard> in a modal
 * for whatever approval is open in useApprovalModalStore. Mounted once in
 * AppLayoutClient — inside ChatStreamProvider so the card's continuation
 * dispatch works — so the notification bell can open an Approve/Deny popup from
 * ANY page without navigating to the chat. Mirrors GlobalTaskModal. A phone
 * notification opens it by address (useApprovalLink).
 */
export default function GlobalApprovalModal() {
  useApprovalLink();
  useApprovalBackStep();
  const open = useApprovalModalStore((s) => s.open);
  const closeApproval = useApprovalModalStore((s) => s.closeApproval);
  const decidingApproval = useApprovalModalStore((s) => s.decidingApproval);
  // Read the live approval row so the modal title can show WHAT is being
  // approved (tool name + label), not just "Tool approval".
  const pending = useChatStore((s) =>
    open ? s.pendingApprovalsByBot[open.botId]?.[open.requestId] : undefined,
  );

  // Hydrate the open approval's bot bucket so the card has its row even when the
  // bell was clicked on a page that never loaded that bot's chat. No-op for the
  // common case where the unified event already populated the store. Hook is
  // called unconditionally with "" when closed (the hydration hook early-returns
  // on empty botId), so hook order stays stable.
  usePendingApprovalsHydration(open?.botId ?? "");

  if (!open) return null;

  return (
    <PopupShell onClose={closeApproval} labelledBy="approval-modal-title"
      overlayClassName="bg-black/60 backdrop-blur-sm"
      // Desktop uses the space: long mount/env/digest values need width, so the
      // panel fills up to 56rem instead of shrinking to the 65ch prose column.
      // Phones fill the width too; the shell's w-max shrank it to the truncated values.
      panelClassName="bg-[#0d1014] shadow-black/50 max-sm:w-full sm:w-[min(56rem,calc(100vw-2rem))] sm:[&_:is(p,[data-popup-prose])]:[max-inline-size:none]"
      dataAttribute="global-approval"
    >
        <div className="mb-3 flex shrink-0 items-center justify-between gap-2 px-3 pt-3 sm:pt-0">
          <div className="flex min-w-0 items-center gap-2">
            <ShieldAlert className="h-4 w-4 shrink-0 text-amber-300/90" aria-hidden />
            <div className="min-w-0">
              <h2 id="approval-modal-title" className="[overflow-wrap:anywhere] text-label font-semibold text-white/90">
                {pending?.toolName
                  ? `${baseToolName(pending.toolName)} approval`
                  : "Tool approval"}
              </h2>
              {pending?.label && (
                <p className="truncate font-mono text-caption text-amber-100/70">
                  {pending.label}
                </p>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={closeApproval}
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-white/55 transition hover:bg-white/10 hover:text-white/90"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain">
          {pending ? (
            <ApprovalCard
              botId={open.botId}
              requestId={open.requestId}
              onDeciding={(deciding) => decidingApproval(open.requestId, deciding)}
              onResolved={closeApproval}
              onNavigate={closeApproval}
            />
          ) : (
            <DecidedApproval botId={open.botId} requestId={open.requestId} />
          )}
        </div>
    </PopupShell>
  );
}
