import { useState, type ReactNode } from "react";
import { X } from "lucide-react";
import { EditorDialog } from "@/lib/ui";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { enablePush } from "@/lib/notifications/webPush";
import { AWAY_GUIDE } from "@/lib/awayAccess";
import type { RelayView } from "./DevicePushControl";

const WIDE_BUTTON = "inline-flex min-h-11 w-full items-center justify-center rounded-lg px-4 text-body focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-45";

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h3 className="font-semibold text-white">{title}</h3>
      {children}
    </div>
  );
}

/**
 * TASK-4766: what BawtHub's push service (services/push-relay) does and sees, before anything goes
 * through it. BawtHub otherwise runs only on the person's own server, so all of it is said here, not
 * behind a link. The privacy policy, the guide and the store listing say the same: change them together.
 */
export default function PushRelayDialog({ relay, on, onClose }: RelayView & { onClose: () => void }) {
  const [busy, setBusy] = useState(false);

  async function turnOn() {
    setBusy(true);
    try {
      await enablePush({ relay: true });
      onClose();
    } catch (err) {
      notifyRequestFailure(err, "Couldn't turn on notifications", { dedupeKey: "device-push" });
      setBusy(false);
    }
  }

  return (
    <EditorDialog label="Notifications and incoming call alerts" size="form" onClose={onClose} closeDisabled={busy}
      bodyClassName="flex flex-col gap-4 px-4 py-4 text-body text-white/85 sm:px-6"
      header={(
        <>
          <h2 className="flex-1 text-body font-semibold text-white">Notifications and incoming call alerts</h2>
          <button type="button" aria-label="Close" onClick={onClose} disabled={busy}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-white/70 hover:bg-white/[0.06]">
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </>
      )}>
      <p>
        {on ? "While this is on," : "If you turn this on,"} your server sends encrypted notifications and incoming call alerts
        to <span className="font-mono">{relay}</span>, a BawtHub service running on Cloudflare. It forwards them to Apple for
        delivery to this iPhone. Call audio doesn&apos;t go through this service.
      </p>
      <p>Your server can&apos;t send them itself, because Apple accepts them for this app only from BawtHub.</p>
      <Part title="What none of them can read">
        <p>The message, who it&apos;s from, and your server&apos;s name. Your server encrypts them and this iPhone opens them.</p>
      </Part>
      <Part title="What this relay and Cloudflare see">
        <ul className="list-disc space-y-1 pl-5">
          <li>Your server&apos;s internet address</li>
          <li>This iPhone&apos;s delivery code from Apple</li>
          <li>The time, the size, and whether it&apos;s a call</li>
        </ul>
        <p>
          The relay doesn&apos;t save these details. Its request logs are off. Cloudflare may keep traffic records, including
          your server&apos;s internet address. It keeps some traffic statistics for at least 31 days.
        </p>
      </Part>
      <Part title="What Apple gets">
        <p>The delivery code, the time, the size, whether it&apos;s a call, and the encrypted message.</p>
      </Part>
      <Part title="If you leave it off">
        <p>Chat and calls you start work as usual. This app won&apos;t notify you when it&apos;s closed, and bots can&apos;t ring you.</p>
        <p>
          To get notifications without this service, open BawtHub in Safari, add it to your Home Screen, and turn them on
          there. Those go from your server straight to Apple.
        </p>
      </Part>
      <Part title="Away from home">
        <p>
          Notifications and rings can still reach you. To open the chat or answer the call, your phone also needs a VPN to
          your home, such as Tailscale.{" "}
          <a href={AWAY_GUIDE} target="_blank" rel="noreferrer" className="text-violet-300 underline">How to set it up</a>
        </p>
      </Part>
      <Part title="Changing your mind">
        <p>Tap the bell and Turn off. This removes this iPhone&apos;s notification and call registrations from this server.</p>
      </Part>
      {!on && (
        <div className="flex flex-col gap-2 border-t border-white/[0.08] pt-4">
          <button type="button" onClick={turnOn} disabled={busy} className={`${WIDE_BUTTON} bg-violet-600 font-medium text-white hover:bg-violet-500`}>
            Turn on through BawtHub and Cloudflare
          </button>
          <button type="button" onClick={onClose} disabled={busy} className={`${WIDE_BUTTON} border border-white/10 text-white/85 hover:bg-white/[0.06]`}>
            Leave off
          </button>
        </div>
      )}
    </EditorDialog>
  );
}
