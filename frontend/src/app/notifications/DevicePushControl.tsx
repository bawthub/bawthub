import { useEffect, useState } from "react";
import { BellRing, Smartphone } from "lucide-react";
import { notify } from "./notify";
import {
  currentPushEnv, currentSubscription, disablePush, enablePush, pushSupport, sendTestPush,
} from "./webPush";

type State = "checking" | "off" | "on" | "blocked" | "needs-home-screen" | "unsupported";

const BUTTON = "inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-white/10 px-2.5 text-caption text-white/85 transition hover:bg-white/[0.06] focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-45";

/** TASK-2812: turn bot push notifications on or off for this device, in the bell. */
export default function DevicePushControl() {
  const [state, setState] = useState<State>(() => {
    const support = pushSupport(currentPushEnv());
    if (support !== "supported") return support;
    return Notification.permission === "denied" ? "blocked" : "checking";
  });
  const [subscription, setSubscription] = useState<PushSubscription | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (state !== "checking") return;
    let alive = true;
    currentSubscription()
      .then((sub) => {
        if (!alive) return;
        setSubscription(sub);
        setState(sub ? "on" : "off");
      })
      .catch(() => alive && setState("off"));
    return () => {
      alive = false;
    };
  }, [state]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      notify.error(err instanceof Error ? err.message : "Couldn't change notifications", { dedupeKey: "device-push" });
    } finally {
      setBusy(false);
    }
  }

  const enable = () => run(async () => {
    if ((await enablePush()) === "denied") {
      setState(Notification.permission === "denied" ? "blocked" : "off");
      return;
    }
    setSubscription(await currentSubscription());
    setState("on");
  });

  const disable = () => run(async () => {
    if (subscription) await disablePush(subscription);
    setSubscription(null);
    setState("off");
  });

  const test = () => run(async () => {
    const { sent } = await sendTestPush();
    if (!sent) throw new Error("No enabled device took the test push");
  });

  if (state === "checking") return null;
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
      {state === "on" && (
        <div className="mt-1 flex flex-wrap items-center gap-1.5">
          <span className="mr-auto text-caption text-emerald-200/90">Bot notifications are on</span>
          <button type="button" onClick={test} disabled={busy} className={BUTTON}>Send test</button>
          <button type="button" onClick={disable} disabled={busy} className={BUTTON}>Turn off</button>
        </div>
      )}
      {state === "blocked" && (
        <p className="mt-1 text-caption text-white/60">Notifications are blocked for this site. Allow them in the browser&apos;s site settings, then reopen this menu.</p>
      )}
      {state === "needs-home-screen" && (
        <p className="mt-1 text-caption text-white/60">On iPhone, add BawtHub to your Home Screen first (Share, then Add to Home Screen), open it from there, and enable notifications here.</p>
      )}
      {state === "unsupported" && (
        <p className="mt-1 text-caption text-white/60">This browser can&apos;t receive push notifications.</p>
      )}
    </section>
  );
}
