"use client";

import { PopupShell } from "@/lib/ui/PopupShell";
import QuotaSummary from "../(app)/(dashboard)/tools/_components/QuotaSummary";
import { useCloseOnNavigate } from "./useCloseOnNavigate";

/** Home's Limits section over whatever page is open; going to another page closes it. */
export default function LimitsPopup({ onClose }: { onClose: () => void }) {
  useCloseOnNavigate(onClose);
  return (
    // On a phone, live notices sit along the bottom edge: the popup ends above them.
    <PopupShell label="Limits" onClose={onClose} dataAttribute="limits"
      overlayClassName="bg-black/70 backdrop-blur-sm max-sm:pb-[calc(env(safe-area-inset-bottom,0px)+3.75rem)]">
      <div className="min-h-0 w-[64rem] max-w-full overflow-y-auto overscroll-contain px-3 pb-3 sm:px-4 sm:pb-4">
        <QuotaSummary onClose={onClose} />
      </div>
    </PopupShell>
  );
}
