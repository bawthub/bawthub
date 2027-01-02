import { useEffect, useState } from "react";
import { BellRing, Smartphone } from "lucide-react";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { Link } from "react-router-dom";
import { devicePush, disablePush, enablePush, openRingScreenSettings, sendTestPush, type DevicePush } from "@/lib/notifications/webPush";

export interface RelayView {
  /** The service's address. */
  relay: string;
  on: boolean;
}

const BUTTON = "inline-flex min-h-11 items-center gap-1.5 rounded-lg border btn-raised px-2.5 text-caption transition focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-45";

const OFF_FAILED = (
  <span role="alert" className="w-full text-caption text-amber-200/90">
    Couldn&apos;t confirm that notifications are off, so they may still arrive. Try again.
  </span>
);

/** TASK-2812: turn bot push notifications on or off for this device, in the bell. */
export default function DevicePushControl({ onNavigate, onRelay }: {
  onNavigate: () => void;
  /** Opens what BawtHub's push service sees, and the choice to use it. */
  onRelay: (view: RelayView) => void;
}) {
  /** Null while checking; "unknown" when that failed. */
  const [device, setDevice] = useState<DevicePush | { state: "unknown" } | null>(null);
  const [busy, setBusy] = useState(false);
  /** Turning off wasn't confirmed: it still shows as on, with this. */
  const [offFailed, setOffFailed] = useState(false);

  const check = async () => setDevice(await devicePush().catch(() => ({ state: "unknown" }) as const));

  useEffect(() => {
    let alive = true;
    devicePush()
      .then((now) => alive && setDevice(now))
      .catch(() => alive && setDevice({ state: "unknown" }));
    return () => {
      alive = false;
    };
  }, []);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      notifyRequestFailure(err, "Couldn't change notifications", { dedupeKey: "device-push" });
    } finally {
      setBusy(false);
    }
  }

  const enable = () => run(async () => {
    try {
      await enablePush();
    } finally {
      await check();
    }
  });

  const disable = () => run(async () => {
    if (!device || !("subscription" in device) || !device.subscription) return;
    setOffFailed(false);
    try {
      await disablePush(device.subscription);
    } catch {
      return setOffFailed(true);
    }
    await check();
  });

  const test = () => run(async () => {
    const { sent } = await sendTestPush();
    if (!sent) throw new Error("No enabled device took the test push");
  });

  const allowRingScreen = () => run(async () => {
    await openRingScreenSettings();
    await check();
  });

  if (!device) return null;
  const { state } = device;
  return (
    <section aria-label="Phone notifications" data-device-push={state}
      className="mt-1 border-t border-white/10 px-1 pt-2">
      <h3 className="flex items-center gap-1.5 text-caption font-semibold uppercase tracking-wide text-white/55">
        <Smartphone className="h-3.5 w-3.5" aria-hidden="true" /> This device
      </h3>
      {state === "off" && (
        <button type="button" onClick={enable} disabled={busy} className={`${BUTTON} mt-1 w-full justify-center`}>
          <BellRing className="h-4 w-4" aria-hidden="true" /> Enable notifications on this device
        </button>
      )}
      {state === "relay-off" && (
        <>
          <p className="mt-1 text-caption text-white/70">Notifications and incoming call alerts are off.</p>
          <button type="button" onClick={() => onRelay({ relay: device.relay, on: false })} className={`${BUTTON} mt-1 w-full justify-center`}>
            Review how it works
          </button>
        </>
      )}
      {state === "unknown" && (
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <span role="alert" className="mr-auto text-caption text-amber-200/90">Couldn&apos;t check whether notifications are on</span>
          <button type="button" onClick={() => run(check)} disabled={busy} className={BUTTON}>Try again</button>
        </div>
      )}
      {state === "on" && (
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {offFailed ? OFF_FAILED : (
            <span className={`text-caption text-emerald-200/90 ${device.relay ? "w-full" : "mr-auto"}`}>
              {device.relay ? "Notifications and incoming call alerts are on" : "Bot notifications are on"}
            </span>
          )}
          {device.relay && (
            <>
              <p className="w-full text-caption text-white/70">
                Through <span className="font-mono text-white/85">{device.relay}</span>, a BawtHub service running on Cloudflare
              </p>
              <button type="button" onClick={() => onRelay({ relay: device.relay!, on: true })} className={`${BUTTON} mr-auto`}>What it sees</button>
            </>
          )}
          <button type="button" onClick={test} disabled={busy} className={BUTTON}>Send test</button>
          <button type="button" onClick={disable} disabled={busy} className={BUTTON}>Turn off</button>
        </div>
      )}
      {state === "on" && device.ringScreenBlocked && (
        <div className="mt-1 flex items-center gap-1.5">
          <span className="mr-auto min-w-0 text-caption text-amber-200/90">Bots&apos; calls can&apos;t fill your lock screen yet</span>
          <button type="button" onClick={allowRingScreen} disabled={busy} className={`${BUTTON} shrink-0`}>Allow in Android</button>
        </div>
      )}
      {state === "blocked" && (
        <p className="mt-1 text-caption text-white/60">Notifications are blocked for this site. Allow them in the browser&apos;s site settings, then reopen this menu.</p>
      )}
      {state === "needs-home-screen" && (
        <p className="mt-1 text-caption text-white/60">On iPhone, add BawtHub to your Home Screen first (Share, then Add to Home Screen), open it from there, and enable notifications here.</p>
      )}
      {state === "app-blocked" && (
        <p className="mt-1 text-caption text-white/60">Notifications are off for BawtHub. Allow them for BawtHub in the phone&apos;s notification settings, then reopen this menu.</p>
      )}
      {state === "app-needs-key" && (device.owner ? (
        <>
          <p className="mt-1 text-caption text-white/60">To send notifications to the iPhone app, first add your Apple push key.</p>
          <Link className={`${BUTTON} mt-1 w-full justify-center`} to="/settings/phone-app#iphone-notifications" onClick={onNavigate}>
            Add the key in Settings
          </Link>
        </>
      ) : (
        <p className="mt-1 text-caption text-white/60">This server can&apos;t send notifications to the iPhone app yet. Its owner has to set that up.</p>
      ))}
      {(state === "app-needs-key" || state === "app-blocked") && device.subscription && (
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          {offFailed ? OFF_FAILED : <span className="mr-auto text-caption text-white/70">This phone is still registered on your server.</span>}
          <button type="button" onClick={disable} disabled={busy} className={BUTTON}>Turn off</button>
        </div>
      )}
      {state === "app-unsupported" && (
        <p className="mt-1 text-caption text-white/60">This version of the app can&apos;t receive notifications.</p>
      )}
      {state === "unsupported" && (
        <p className="mt-1 text-caption text-white/60">This browser can&apos;t receive push notifications.</p>
      )}
    </section>
  );
}
