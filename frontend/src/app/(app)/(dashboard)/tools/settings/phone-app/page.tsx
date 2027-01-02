"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Loader2, Smartphone } from "lucide-react";
import LoadError from "../../_components/LoadError";
import { BELOW_NAV, useHashScroll } from "../../_components/useHashScroll";
import AwayFromHomeLink from "../_components/AwayFromHomeLink";
import SectionHeader from "../_components/SectionHeader";
import AwayFromHome from "./AwayFromHome";
import { phoneAddress } from "../updates/updatesView";
import { useUpdatesView } from "../updates/useUpdatesView";
import AtHome, { AppUnavailable, mainButton } from "./AtHome";
import { useBotIcon } from "@/lib/bots/useBotIcon";
import { notify } from "@/lib/notifications/notify";
import { Select } from "@/lib/ui";
import { useBots } from "@/lib/useBots";
import { hasCapability, inNativeShell, shellCall, shellInfo, type ShellInfo } from "@/lib/nativeShell";
import { stopAllowingOutsideAi, useOutsideAi } from "@/app/nativeShell/outsideAi";
import { appBuildQuery, versusOffered, type AppBuild } from "@/app/nativeShell/appBuild";
import { assistantBot } from "@/app/nativeShell/NativeShellBridge";
import { writeDevicePreference } from "@/lib/devicePreference";
import { DEVICE_PREF_KEYS } from "@/lib/prefKeys";
import { busyClick } from "@/lib/pressFeedback";
import { requestApi } from "@/lib/opsApi";
import { formatBytes } from "@/lib/format";

/**
 * Settings › Phone app (TASK-2951): download the Android app this server
 * offers, see whether the installed one is current, and pick the bot the
 * phone's assistant button calls. The app loads this web app, so everything
 * else updates with the server; a new download is only needed when the app
 * itself changes.
 */

/** With an `id`, a link to `#id` scrolls to it, also from this page itself. */
function Card({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  const section = useHashScroll(id);
  return (
    <section ref={section} id={id} className={`${BELOW_NAV} rounded-xl border border-white/10 bg-white/[0.03] p-3`}>
      <h2 className="mb-2 text-body font-semibold text-[var(--text-primary)]">{title}</h2>
      {children}
    </section>
  );
}

/** The installed app's version, and its update when this server has a newer one. */
export function DownloadCard({ build, shell }: { build: AppBuild | undefined; shell: ShellInfo }) {
  if (!build) return <p className="text-caption text-white/50">Checking…</p>;
  if (!build.available) return <AppUnavailable />;
  const versus = versusOffered(shell, build);
  const current = versus >= 0;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-caption text-white/70">
        Version {build.versionName}
        {build.builtAt ? `, built ${new Date(build.builtAt).toLocaleDateString()}` : ""}
        {build.size ? ` · ${formatBytes(build.size)}` : ""}
      </p>
      <p className={current ? "text-caption text-emerald-300" : "text-caption text-amber-300"}>
        {versus === 0
          ? "You're on this version."
          : `This phone has version ${shell.appVersion}${current ? ", which is newer." : hasCapability(shell, "updateApp") ? ". In your browser, tap Download for Android, then open the file." : ". Download to update."}`}
      </p>
      {/* The app can't install its own update (Play Protect, TASK-4703); it opens this page in the browser. */}
      {!current && (hasCapability(shell, "updateApp") ? (
        <button type="button" className={mainButton} onClick={(event) => busyClick(event, () => shellCall("updateApp").catch(() => notify.error("Couldn't open the update. Try again.")))}>
          <Download className="h-4 w-4" /> Update in browser
        </button>
      ) : (
        <a href="/api/shell/app/download" download className={mainButton}>
          <Download className="h-4 w-4" /> Download for Android
        </a>
      ))}
    </div>
  );
}

function AssistantCard({ iphone }: { iphone: boolean }) {
  const { bots } = useBots();
  const botIcon = useBotIcon();
  const [choice, setChoice] = useState<string>(() => assistantBot() ?? "");
  const save = (slug: string) => {
    setChoice(slug);
    writeDevicePreference(DEVICE_PREF_KEYS.assistantBot, slug || null);
  };
  return (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col gap-1 text-caption text-white/70">
        {iphone ? "The Action button calls" : "The assistant button calls"}
        <Select value={choice} onChange={save} triggerClassName="min-h-[44px]"
          options={[
            { value: "", label: "The last bot you used" },
            ...bots.map((bot) => ({ value: bot.slug, label: bot.name, icon: botIcon(bot.slug) })),
          ]} />
      </label>
      {iphone ? (
        <>
          <p className="text-caption text-white/55">Saved on this device. To set up the Action button:</p>
          <ol className="list-decimal space-y-1 pl-5 text-caption text-white/70">
            <li>Open the iPhone&apos;s Settings › Action Button.</li>
            <li>Swipe to Shortcut and tap Choose a Shortcut.</li>
            <li>Pick BawtHub › Talk to your bot.</li>
          </ol>
          <p className="text-caption text-white/55">
            You can also say “Hey Siri, talk to BawtHub”, or add the button to the lock screen or Control Center.
          </p>
        </>
      ) : (
        <>
          <p className="text-caption text-white/55">
            Saved on this device. To use the assistant button, open Android Settings › Apps › Default apps › Digital
            assistant app, and choose BawtHub.
          </p>
          <p className="text-caption text-white/70">
            When you press the assistant button, Google’s speech service turns your voice into text. If it’s
            unavailable, Android uses your phone’s default speech service. Either service may send your audio to its
            servers. When you dictate in the BawtHub app, your voice goes to your own BawtHub server instead.
          </p>
        </>
      )}
    </div>
  );
}

const quietButton = "mt-2 inline-flex min-h-11 items-center rounded-lg border border-white/15 px-3 text-caption text-white/80 hover:bg-white/10";

/** TASK-4766: what this iPhone was allowed to have sent on, and taking that back (outsideAi.ts). */
export function OutsideAiCard() {
  const { applies, companies, allowed } = useOutsideAi();
  if (applies === false) return <p className="text-caption text-white/70">Your server is too old to say which it uses, so this iPhone doesn&apos;t ask. Update BawtHub to see them here.</p>;
  if (!companies) return <p className="text-caption text-white/70">Couldn&apos;t check which outside AI services your server uses. Nothing is sent until it can be checked.</p>;
  if (!companies.length) return <p className="text-caption text-white/70">Your server uses none.</p>;
  const names = companies.filter(({ id }) => allowed.includes(id)).map(({ name }) => name);
  return (
    <>
      <p className="text-caption text-white/70">
        {names.length ? `Allowed on this iPhone: ${names.join(", ")}` : "None allowed on this iPhone. You'll be asked before the next message or call."}
      </p>
      {names.length ? (
        <>
          <button type="button" onClick={stopAllowingOutsideAi} className={quietButton}>Stop allowing</button>
          <p className="mt-1 text-caption text-white/55">
            You&apos;ll be asked again before the next message or call. It doesn&apos;t take back what was already sent.
          </p>
        </>
      ) : null}
    </>
  );
}

interface ShellServers {
  current: string;
  servers: Array<{ name: string; url: string }>;
}

/** Which install the app opens; only shown when the app was built with more than one. */
function ServerCard({ servers }: { servers: ShellServers }) {
  const [error, setError] = useState<string | null>(null);
  const choose = (url: string) => {
    setError(null);
    // The app reloads onto the chosen server; nothing else to do here.
    shellCall("setServer", { url }).catch((e: unknown) => setError(e instanceof Error ? e.message : "Couldn't switch."));
  };
  return (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col gap-1 text-caption text-white/70">
        This app opens
        <select
          value={servers.current}
          onChange={(e) => choose(e.target.value)}
          className="min-h-[44px] rounded-lg border border-white/10 bg-black/30 px-2 text-body text-white"
        >
          {servers.servers.map((s) => (
            <option key={s.url} value={s.url}>
              {s.name} ({new URL(s.url).host})
            </option>
          ))}
        </select>
      </label>
      {error && <p role="alert" className="text-caption text-red-300">{error}</p>}
      <p className="text-caption text-white/55">
        Saved in the app. Each server has its own sign-in. You can also long-press the app icon to switch,
        which works even when a server won't load.
      </p>
    </div>
  );
}

const APPLE_PUSH_API = "/api/notifications/apple-push";

interface ApplePushView {
  ready: boolean;
  owner?: boolean;
  keyId?: string | null;
  teamId?: string | null;
}

const field = "w-full rounded-lg border border-white/15 bg-black/30 px-3 py-2 text-body text-white/90 placeholder:text-white/35 focus:border-sky-400/60 focus:outline-none";

/** TASK-4005: the key this server signs iPhone notifications with. Owner only. */
function ApplePushCard({ view, iphone, selfSigned }: { view: ApplePushView; iphone: boolean; selfSigned: boolean }) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(selfSigned && !view.ready);
  const [keyId, setKeyId] = useState(view.keyId ?? "");
  const [teamId, setTeamId] = useState(view.teamId ?? "");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await requestApi(APPLE_PUSH_API, { method: "PUT", body: JSON.stringify({ keyId, teamId, key }) });
      setKey("");
      setEditing(false);
      notify.success("Apple push key saved.");
      await client.invalidateQueries({ queryKey: ["apple-push"] });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save the key.");
    } finally {
      setBusy(false);
    }
  };
  if (!editing) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2">
        {view.ready ? (
          <p className="text-caption text-white/70">
            <span className="text-emerald-300">Apple push key saved.</span>{" "}
            {iphone ? "Check this iPhone's status in the bell menu." : "Each iPhone's status is in its app's bell menu."}
            <span className="block text-white/45">Key {view.keyId}, team {view.teamId}</span>
          </p>
        ) : (
          <p className="text-caption text-white/70">Not set up. Only an iPhone app you signed yourself needs this. The App Store app, Android and browsers work without it.</p>
        )}
        <button type="button" onClick={() => setEditing(true)}
          className="min-h-11 rounded-lg border btn-raised px-3 text-caption">{view.ready ? "Replace key" : "Add key"}</button>
      </div>
    );
  }
  return (
    <form className="@container flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <p className="text-caption text-white/60">
        Apple delivers these, and needs a push key from the paid developer account that signed your iPhone app. Create
        one at developer.apple.com under Keys, with Apple Push Notifications on.
      </p>
      <div className="grid gap-2 @[28rem]:grid-cols-2">
        <label className="flex flex-col gap-1 text-caption text-white/60">
          Key ID
          <input className={field} value={keyId} onChange={(e) => setKeyId(e.target.value.toUpperCase())} maxLength={10}
            autoComplete="off" spellCheck={false} />
        </label>
        <label className="flex flex-col gap-1 text-caption text-white/60">
          Team ID
          <input className={field} value={teamId} onChange={(e) => setTeamId(e.target.value.toUpperCase())} maxLength={10}
            autoComplete="off" spellCheck={false} />
        </label>
      </div>
      <label className="flex flex-col gap-1 text-caption text-white/60">
        Key file (.p8)
        <input type="file" onChange={(e) => { void e.target.files?.[0]?.text().then(setKey); }}
          className="min-h-11 text-caption text-white/80 file:mr-3 file:min-h-11 file:rounded-lg file:border-0 file:bg-white/10 file:px-3 file:text-white/90" />
      </label>
      <p className="text-caption text-white/45">Stored encrypted on this server and never shown again.</p>
      {error ? <p role="alert" className="rounded-lg bg-red-500/10 p-2 text-caption text-red-300">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy || keyId.length !== 10 || teamId.length !== 10 || !key}
          className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-sky-600 px-4 text-caption font-semibold text-white hover:bg-sky-500 disabled:opacity-50">
          {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}Save key
        </button>
        <button type="button" onClick={() => { setEditing(false); setKey(""); setError(null); }}
          className="min-h-11 rounded-lg border btn-raised px-3 text-caption">Cancel</button>
      </div>
    </form>
  );
}

export default function PhoneAppSettingsPage() {
  // Undefined until the app has said which phone this is.
  const [shell, setShell] = useState<ShellInfo | null | undefined>(() => (inNativeShell() ? undefined : null));
  const iphone = shell?.platform === "ios";
  // The download is the Android app.
  const build = useQuery({ ...appBuildQuery, enabled: shell !== undefined && !iphone });
  const applePush = useQuery({ queryKey: ["apple-push"], queryFn: () => requestApi<ApplePushView>(APPLE_PUSH_API), retry: false });
  const updates = useUpdatesView();
  const address = phoneAddress(updates.data, window.location.origin);
  const [servers, setServers] = useState<ShellServers | null>(null);
  useEffect(() => {
    let live = true;
    void shellInfo().then((info) => {
      if (!live) return;
      setShell(info);
      if (!hasCapability(info, "servers")) return;
      shellCall<ShellServers>("servers")
        .then((s) => {
          if (live) setServers(s);
        })
        .catch(() => {});
    });
    return () => {
      live = false;
    };
  }, []);

  if (shell === undefined) return <SectionHeader title="Phone app" />;
  return (
    <div className="flex flex-col gap-3">
      <SectionHeader
        title="Phone app"
        description={!shell
          ? "Use BawtHub on your phone. Android has an app, with voice calls that work like phone calls in the car and on headsets. iPhone uses Safari."
          : iphone
          ? "BawtHub as an iPhone app: voice calls keep going off screen and on the lock screen, and the Action button calls a bot."
          : "BawtHub as an Android app: voice calls work like phone calls in the car and on headsets, and the assistant button calls a bot."}
      />
      {build.isError && (
        <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-caption text-red-300">
          {build.error instanceof Error ? build.error.message : "Couldn't check the phone app."}
        </p>
      )}
      {shell ? (
        <Card title="This app">
          <div className="flex items-start gap-3">
            <Smartphone className="mt-0.5 h-5 w-5 shrink-0 text-white/50" />
            <div className="min-w-0 flex-1">
              {iphone ? <p className="text-caption text-white/70">Version {shell.appVersion}</p>
                : <DownloadCard build={build.data} shell={shell} />}
              {address ? <AwayFromHomeLink /> : null}
            </div>
          </div>
        </Card>
      ) : address === undefined && updates.error ? <LoadError what="This install's address" load={updates} />
        : address === undefined || (address && build.isPending) ? <p role="status" className="p-3 text-body text-white/50">Checking address…</p>
        : <AtHome build={build.data ?? { available: false }} address={address} free={!!updates.data?.address?.managed}
            onCheck={() => updates.refetch()} />}
      {address !== undefined && <AwayFromHome address={address} />}
      <Card title={iphone ? "Action button and Siri" : "Assistant button"}>
        <AssistantCard iphone={iphone} />
      </Card>
      {hasCapability(shell, "outsideAi") && (
        <Card title="Outside AI services"><OutsideAiCard /></Card>
      )}
      {applePush.data?.owner && (
        <Card id="iphone-notifications" title="iPhone notifications">
          <ApplePushCard key={String(applePush.data.ready)} view={applePush.data} iphone={iphone} selfSigned={iphone && !hasCapability(shell, "pushRelay")} />
        </Card>
      )}
      {servers && servers.servers.length > 1 && (
        <Card title="Server">
          <ServerCard servers={servers} />
        </Card>
      )}
    </div>
  );
}
