import { X } from "lucide-react";
import type { ReactNode } from "react";
import { PopupShell } from "@/lib/ui";

/**
 * Prompt registry popup: full-screen on phones (shared shell safe-area and
 * 100dvh), a bounded card on desktop. onClose owns unsaved-change guards; it
 * runs for Escape, the backdrop and the close button alike.
 */
export default function PromptModal({
  title,
  description,
  onClose,
  children,
  footer,
}: {
  title: string;
  description: string;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <PopupShell
      onClose={onClose}
      labelledBy="prompt-modal-title"
      zClassName="z-[1200]"
      overlayClassName="bg-slate-950/80 backdrop-blur-sm"
      dataAttribute="prompt-editor"
    >
      <header className="flex-none border-b border-white/10 bg-white/[0.025] px-4 py-3 sm:px-6 sm:py-4">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 id="prompt-modal-title" className="truncate text-title font-semibold text-white/95">
              {title}
            </h2>
            <p className="mt-1 text-body text-white/45">{description}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={`Close ${title}`}
            className="flex min-h-11 min-w-11 items-center justify-center rounded-xl text-white/50 transition hover:bg-white/[0.07] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-300/60"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-6">{children}</div>
      {footer ? (
        <footer className="flex-none border-t border-white/10 px-3 py-3 sm:px-6 sm:py-4">{footer}</footer>
      ) : null}
    </PopupShell>
  );
}
