"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, Smartphone } from "lucide-react";
import SectionHeader from "../_components/SectionHeader";
import { useBots } from "@/lib/useBots";
import { hasCapability, shellCall, shellInfo, type ShellInfo } from "@/app/nativeShell/nativeShell";
import { ASSISTANT_BOT_KEY, assistantBot } from "@/app/nativeShell/NativeShellBridge";

/**
 * Settings › Phone app (TASK-2951): download the Android app this server
 * offers, see whether the installed one is current, and pick the bot the
 * phone's assistant button calls. The app loads this web app, so everything
 * else updates with the server; a new download is only needed when the app
 * itself changes.
 */

interface AppBuild {
  available: boolean;
  versionName?: string;
  versionCode?: number;
  builtAt?: string;
  size?: number;
}

async function fetchBuild(): Promise<AppBuild> {
  const res = await fetch("/api/shell/app", { credentials: "same-origin" });
  if (!res.ok) throw new Error("Couldn't check the phone app.");
  return (await res.json()) as AppBuild;
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <h2 className="mb-2 text-body font-semibold text-[var(--text-primary)]">{title}</h2>
      {children}
    </section>
  );
}

function megabytes(bytes?: number) {
  return bytes ? `${(bytes / 1_048_576).toFixed(1)} MB` : "";
}

function DownloadCard({ build, shell }: { build: AppBuild | undefined; shell: ShellInfo | null }) {
  if (!build) return <p className="text-caption text-white/50">Checking…</p>;
  if (!build.available) {
    return (
      <p className="text-caption text-white/55">
        The phone app download isn't reachable from this server right now. Get it from{" "}
        <a className="underline" href="https://github.com/bawthub/bawthub/releases?q=android-app&expanded=true" target="_blank" rel="noreferrer">
          the BawtHub releases page
        </a>
        .
      </p>
    );
  }
  const current = shell && shell.appVersion === build.versionName;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-caption text-white/70">
        Version {build.versionName}
        {build.builtAt ? `, built ${new Date(build.builtAt).toLocaleDateString()}` : ""}
        {build.size ? ` · ${megabytes(build.size)}` : ""}
      </p>
      {shell && (
        <p className={current ? "text-caption text-emerald-300" : "text-caption text-amber-300"}>
          {current ? "You're on this version." : `This phone has version ${shell.appVersion}. Download to update.`}
        </p>
      )}
      {!current && (
        <a
          href="/api/shell/app/download"
          download
          className="inline-flex min-h-[44px] w-fit items-center gap-2 rounded-lg bg-violet-500/80 px-4 text-body font-medium text-white hover:bg-violet-500"
        >
          <Download className="h-4 w-4" /> Download for Android
        </a>
      )}
      {!shell && (
        <p className="text-caption text-white/55">
          Open this page on the phone and tap Download. Android asks once to allow installs from your browser; then
          open the downloaded file. Updates install the same way over the old version. If the app asks for a
          server address, enter <span className="font-mono text-white/80">{window.location.origin}</span>.
        </p>
      )}
    </div>
  );
}

function AssistantCard() {
  const { bots } = useBots();
  const [choice, setChoice] = useState<string>(() => assistantBot() ?? "");
  const save = (slug: string) => {
    setChoice(slug);
    try {
      if (slug) localStorage.setItem(ASSISTANT_BOT_KEY, slug);
      else localStorage.removeItem(ASSISTANT_BOT_KEY);
    } catch {
      // Storage off: the button keeps calling the last bot used.
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <label className="flex flex-col gap-1 text-caption text-white/70">
        The assistant button calls
        <select
          value={choice}
          onChange={(e) => save(e.target.value)}
          className="min-h-[44px] rounded-lg border border-white/10 bg-black/30 px-2 text-body text-white"
        >
          <option value="">The last bot you used</option>
          {bots.map((bot) => (
            <option key={bot.slug} value={bot.slug}>
              {bot.name}
            </option>
          ))}
        </select>
      </label>
      <p className="text-caption text-white/55">
        Saved on this device. To use the assistant button, open Android Settings › Apps › Default apps › Digital
        assistant app, and choose BawtHub.
      </p>
    </div>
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
        Saved in the app. Each server has its own sign-in. You can also long-press the app icon and tap Switch
        server, which works even when a server won't load.
      </p>
    </div>
  );
}

export default function PhoneAppSettingsPage() {
  const build = useQuery({ queryKey: ["shell-app-build"], queryFn: fetchBuild });
  const [shell, setShell] = useState<ShellInfo | null>(null);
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

  return (
    <div className="flex flex-col gap-3">
      <SectionHeader
        title="Phone app"
        description="BawtHub as an Android app: voice calls work like phone calls in the car and on headsets, and the assistant button calls a bot."
      />
      {build.isError && (
        <p role="alert" className="rounded-lg bg-red-500/10 px-3 py-2 text-caption text-red-300">
          {build.error instanceof Error ? build.error.message : "Couldn't check the phone app."}
        </p>
      )}
      <Card title={shell ? "This app" : "Get the app"}>
        <div className="flex items-start gap-3">
          <Smartphone className="mt-0.5 h-5 w-5 shrink-0 text-white/50" />
          <DownloadCard build={build.data} shell={shell} />
        </div>
      </Card>
      <Card title="Assistant button">
        <AssistantCard />
      </Card>
      {servers && servers.servers.length > 1 && (
        <Card title="Server">
          <ServerCard servers={servers} />
        </Card>
      )}
    </div>
  );
}
