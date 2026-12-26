"use client";

import { Info, CheckCircle2, AlertTriangle, AlertCircle, X } from "lucide-react";
import Link from "@/lib/AppLink";
import { RelayLane } from "./InterBotRelay";
import { RelayDeliveryControls } from "./RelayDeliveryControls";
import type { NotificationEvent, NotificationTone } from "@/lib/notifications/useNotificationStore";

export const TONE = {
  info: { Icon: Info, color: "text-sky-300", label: "Info" },
  success: { Icon: CheckCircle2, color: "text-emerald-300", label: "Success" },
  warning: { Icon: AlertTriangle, color: "text-amber-300", label: "Warning" },
  error: { Icon: AlertCircle, color: "text-red-300", label: "Error" },
} satisfies Record<NotificationTone, unknown>;

/** An immutable receipt: no exit animation or expiry can erase it mid-read. */
export default function NotificationItem({
  notification,
  active,
  relayActionable,
  onDismiss,
}: {
  notification: NotificationEvent;
  active: boolean;
  relayActionable: boolean;
  onDismiss: (id: string) => void;
}) {
  const { Icon, color, label } = TONE[notification.tone];
  const date = new Date(notification.createdAt);
  return (
    <li className="flex gap-2.5 border-b border-white/10 px-3 py-3 last:border-0" data-event-sequence={notification.sequence}>
      <Icon aria-hidden="true" className={`mt-0.5 h-4 w-4 shrink-0 ${color}`} />
      <div className="min-w-0 flex-1">
        <div className="mb-1 flex items-center gap-2 text-caption leading-4">
          <span className={`font-medium ${color}`}>{label}</span>
          {notification.source && <span className="truncate text-white/60">{notification.source}</span>}
          <time className="ml-auto shrink-0 font-mono tabular-nums text-white/60" dateTime={date.toISOString()} title={date.toLocaleString()}>
            {date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}
          </time>
        </div>
        {notification.relay
          ? <div className="mb-1"><RelayLane relay={notification.relay} compact /></div>
          : notification.title && <p className="mb-1 break-words text-body font-semibold text-white/90">{notification.title}</p>}
        {notification.relay
          ? <RelayDeliveryControls relay={notification.relay} actionable={relayActionable} />
          : <p className="whitespace-pre-wrap break-words text-body leading-relaxed text-white/80 [overflow-wrap:anywhere]">{notification.message}</p>}
        {(notification.action?.href || (active && (notification.action?.onClick || (!notification.relay && notification.durationMs === null)))) && (
          <div className="mt-2 flex items-center gap-2">
            {notification.action?.href && <Link href={notification.action.href}
              className="inline-flex min-h-11 items-center rounded-lg bg-white/10 px-3 text-body text-white/90 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-sky-300">
              {notification.action.label}
            </Link>}
            {active && notification.action?.onClick && (
              <button type="button" onClick={() => { notification.action?.onClick?.(); onDismiss(notification.id); }}
                className="min-h-11 rounded-lg bg-white/10 px-3 text-body text-white/90 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-sky-300">
                {notification.action.label}
              </button>
            )}
            {active && notification.durationMs === null && (
              <button type="button" onClick={() => onDismiss(notification.id)} aria-label="Dismiss active notification"
                className="flex min-h-11 items-center gap-1 rounded-lg px-3 text-caption text-white/70 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-sky-300">
                <X className="h-3.5 w-3.5" /> Dismiss
              </button>
            )}
          </div>
        )}
      </div>
    </li>
  );
}
