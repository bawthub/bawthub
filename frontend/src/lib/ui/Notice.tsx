import clsx from "clsx";
import { AlertTriangle, Check, CircleAlert, Info, X } from "lucide-react";
import type { ComponentPropsWithoutRef, ReactNode } from "react";

const TONES = {
  error: { Icon: CircleAlert, box: "border-red-400/30 bg-red-500/10 text-red-100", icon: "text-red-300" },
  warning: { Icon: AlertTriangle, box: "border-amber-300/25 bg-amber-400/10 text-amber-100", icon: "text-amber-300" },
  info: { Icon: Info, box: "border-cyan-300/20 bg-cyan-300/5 text-cyan-100", icon: "text-cyan-300" },
  success: { Icon: Check, box: "border-emerald-300/20 bg-emerald-400/10 text-emerald-100", icon: "text-emerald-300" },
} as const;

export type NoticeTone = keyof typeof TONES;

/**
 * The app's message box (TASK-3981): what went wrong, what to know, what worked.
 * Errors and successes are announced as they appear; a standing warning or tip
 * is not. Pass `live` when that default is wrong for the message.
 */
export function Notice({ tone, size = "md", title, action, onDismiss, live = tone === "error" || tone === "success", className, children, ...rest }: {
  tone: NoticeTone;
  /** sm sits beside a control; md stands on its own. */
  size?: "sm" | "md";
  title?: ReactNode;
  /** Sits at the right, and moves under the text when there is no room. */
  action?: ReactNode;
  onDismiss?: () => void;
  live?: boolean;
} & Omit<ComponentPropsWithoutRef<"div">, "title" | "role">) {
  const { Icon, box, icon } = TONES[tone];
  const small = size === "sm";
  return (
    <div {...rest} data-notice={tone} role={live ? (tone === "error" ? "alert" : "status") : undefined}
      className={clsx("flex min-w-0 items-start gap-2 border text-left", small ? "rounded-lg px-2.5 py-1.5 text-caption" : "rounded-xl px-3 py-2.5 text-body", box, className)}>
      <div className={clsx("flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2.5", small ? "pl-5.5" : "pl-6")}>
        <div className={clsx("relative min-w-0 flex-1 select-text [overflow-wrap:anywhere]", action && "basis-48")}>
          {/* Hangs off the text, so it stays on the first line when a taller action moves the text down. */}
          <span className="absolute right-full top-0 mr-2 flex h-[1lh] items-center">
            <Icon className={clsx(small ? "h-3.5 w-3.5" : "h-4 w-4", icon)} aria-hidden="true" />
          </span>
          {title ? <p className="font-semibold">{title}</p> : null}
          {children ? <div className={clsx("space-y-1.5", title && "mt-0.5 opacity-85")}>{children}</div> : null}
        </div>
        {action ? <div className="-my-1 flex max-w-full flex-wrap items-center gap-2">{action}</div> : null}
      </div>
      {onDismiss ? (
        <button type="button" onClick={onDismiss} aria-label="Dismiss"
          className="-my-1 -mr-1.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg opacity-70 transition-opacity hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring)] pointer-coarse:-my-2 pointer-coarse:-mr-2.5 pointer-coarse:h-11 pointer-coarse:w-11">
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}
