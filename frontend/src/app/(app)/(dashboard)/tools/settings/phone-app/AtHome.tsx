"use client";

import { useState, type ReactNode } from "react";
import { Download } from "lucide-react";
import { isAppleMobile } from "@/lib/notifications/webPush";
import { Badge } from "@/lib/ui/Badge";
import { Button } from "@/lib/ui/Button";
import { CopyLine } from "@/lib/ui/CopyLine";
import AwayFromHomeLink from "../_components/AwayFromHomeLink";
import { PHONE_ACCESS_COMMAND } from "../updates/updatesView";

/**
 * Settings › Phone app › At home (TASK-4727): the steps for getting this
 * install onto a phone on the same network. Shown in a browser; the installed
 * app shows its own version instead.
 */

export interface AppBuild {
  available: boolean;
  versionName?: string;
  versionCode?: number;
  builtAt?: string;
  size?: number;
  /** The viewer has a live sign-in made on a phone. */
  phoneSignedIn?: boolean;
}

export type Device = "iPhone" | "iPad" | "android" | "computer";

/** What this browser runs on. A narrow window on a computer is still a computer. */
export function deviceOf(nav: { userAgent: string; maxTouchPoints: number } | undefined = globalThis.navigator): Device {
  if (!nav) return "computer";
  if (/Android/.test(nav.userAgent)) return "android";
  if (isAppleMobile(nav)) return /iPhone|iPod/.test(nav.userAgent) ? "iPhone" : "iPad";
  return "computer";
}

/** The page's main button: the one thing to press next. */
export const mainButton = "inline-flex min-h-11 w-fit items-center justify-center gap-2 rounded-lg bg-violet-500/80 px-4 py-2 text-body font-medium text-white hover:bg-violet-500 disabled:cursor-not-allowed disabled:opacity-50";
const APP_DOWNLOAD = "/api/shell/app/download";
const textLink = "inline-flex min-h-11 w-fit items-center text-left text-body text-sky-300 hover:underline";
const summary = "min-h-11 cursor-pointer py-2.5 text-body font-medium text-sky-300";

export function AppUnavailable() {
  return (
    <p className="text-body text-white/70">
      The phone app download isn&apos;t reachable from this server right now. Get it from{" "}
      <a className="underline" href="https://github.com/bawthub/bawthub/releases?q=android-app&expanded=true" target="_blank" rel="noreferrer">
        the BawtHub releases page
      </a>
      .
    </p>
  );
}

/** Two columns where the card has room, one above the other where it doesn't. */
export function Columns({ children, aside }: { children: ReactNode; aside: ReactNode }) {
  return (
    <div className="grid gap-4 @[690px]:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] @[690px]:gap-6">
      <div className="flex min-w-0 flex-col gap-2">{children}</div>
      <aside className="flex min-w-0 flex-col gap-2 border-t border-white/10 pt-3.5 @[690px]:border-l @[690px]:border-t-0 @[690px]:pl-6 @[690px]:pt-0">{aside}</aside>
    </div>
  );
}

function Title({ children, focus = false }: { children: ReactNode; focus?: boolean }) {
  return (
    <h2 tabIndex={-1} ref={focus ? (node) => node?.focus({ preventScroll: true }) : undefined}
      className="text-reading font-semibold text-white/90 outline-none">{children}</h2>
  );
}

const Aside = ({ children }: { children: ReactNode }) => <h3 className="text-reading font-semibold text-white/90">{children}</h3>;
const Text = ({ children }: { children: ReactNode }) => <p className="text-body leading-6 text-white/75">{children}</p>;

function ComputerSteps({ build, address, free, opened }: { build: AppBuild; address: string; free: boolean; opened: boolean }) {
  return (
    <Columns aside={<>
      <Aside>On your phone</Aside>
      <Text>On iPhone, read reports in your browser. On Android, open Settings › Phone app to install the app.</Text>
      {build.available ? (
        <a className={textLink} href={APP_DOWNLOAD} download>Save Android file to this computer (v{build.versionName})</a>
      ) : <AppUnavailable />}
    </>}>
      <Title focus={opened}>Your address is ready</Title>
      <Text>Connect your phone to the same network as the computer running BawtHub. Open this address in the phone&apos;s browser and sign in.</Text>
      <CopyLine command={address} label="Copy address" />
      {free && (
        <a className={textLink} href="https://github.com/bawthub/bawthub/blob/main/docs/INSTALL.md" target="_blank" rel="noreferrer">
          About this free address ↗
        </a>
      )}
    </Columns>
  );
}

function AndroidSteps({ build, address }: { build: AppBuild; address: string }) {
  if (!build.available) return <div className="flex flex-col gap-2"><Title>Install BawtHub on Android</Title><AppUnavailable /></div>;
  return (
    <Columns aside={<>
      <Aside>Open BawtHub and sign in</Aside>
      <Text>If the app asks for a server address, enter:</Text>
      <CopyLine command={address} label="Copy address" />
    </>}>
      <Title>Install BawtHub on Android</Title>
      <ol className="list-decimal space-y-3 pl-5 text-body leading-6 text-white/75 marker:font-semibold marker:text-sky-300">
        <li>
          <a href={APP_DOWNLOAD} download className={mainButton}><Download className="h-4 w-4" /> Download for Android</a>
          <span className="mt-1.5 block text-label text-white/65">
            v{build.versionName} · If Chrome says “File might be harmful”, choose “Download anyway” only if you trust this
            site and the file name matches BawtHub and this version. Otherwise, cancel.
          </span>
        </li>
        <li>
          Open the file. If Chrome’s Open message is gone, find it in Chrome’s menu under Downloads. If asked, allow installs from this browser. Tap <b className="font-semibold text-white">Install</b> or{" "}
          <b className="font-semibold text-white">Update</b>.
        </li>
      </ol>
    </Columns>
  );
}

type Check = () => Promise<{ isError: boolean }>;

function AddressNeeded({ onCheck }: { onCheck: Check }) {
  const [result, setResult] = useState("");
  const check = async () => {
    setResult("");
    const { isError } = await onCheck();
    setResult(isError ? "Couldn’t check. Try again." : "No HTTPS address yet.");
  };
  return (
    <div className="flex max-w-3xl flex-col gap-2">
      <Title>Give this computer a free HTTPS address</Title>
      <Text>
        BawtHub runs the address service on Cloudflare. Anyone can look up the name and this computer&apos;s local address.
        The name stays in public certificate records permanently. Chats, files and calls don&apos;t go through it.
      </Text>
      <details>
        <summary className={summary}>What the service sees and keeps</summary>
        <Text>
          Every five minutes, it sees the name, local and internet addresses and a code based on the computer&apos;s ID. It
          keeps the name, local address, country, when it was made and last checked in, and hashes of the code and internet
          address.
        </Text>
      </details>
      <Text>
        You can use your own domain instead. Without HTTPS you can still read reports in a browser, but the Android app
        won&apos;t connect.
      </Text>
      <details open>
        <summary className={summary}>Set up the free address yourself</summary>
        <div className="flex flex-col gap-2">
          <Text>
            On the computer that runs BawtHub, open a terminal. On Windows, run{" "}
            <code className="whitespace-nowrap font-mono">wsl -d BawtHub</code> first. Only run this if you agree to publish
            the name and local address.
          </Text>
          <CopyLine command={PHONE_ACCESS_COMMAND} />
        </div>
      </details>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Button size="lg" className="min-h-11 @max-[450px]:w-full" onClick={check}>
          Check for my address
        </Button>
        <p role="status" className="text-body text-white/65">{result}</p>
      </div>
    </div>
  );
}

export default function AtHome({ build, address, free, onCheck, device = deviceOf() }: {
  build: AppBuild;
  /** The one a phone can open, or null when there is none yet. */
  address: string | null;
  /** The address is the free one BawtHub's name service gives out. */
  free: boolean;
  onCheck: Check;
  device?: Device;
}) {
  const [opened, setOpened] = useState(false);
  const collapsed = !!address && device === "computer" && !!build.phoneSignedIn && !opened;
  return (
    <section aria-label="At home" className="@container rounded-xl border border-white/10 bg-white/[0.03] p-3">
      {!address ? <AddressNeeded onCheck={onCheck} />
        : collapsed ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <h2 className="text-body font-semibold text-white/90">At home</h2>
            <Badge tone="good">Signed in</Badge>
            <Button className="ml-auto min-h-11" onClick={() => setOpened(true)}>Phone setup</Button>
          </div>
        ) : device === "android" ? <AndroidSteps build={build} address={address} />
        : device === "computer" ? <ComputerSteps build={build} address={address} free={free} opened={opened} />
        : (
          <div className="flex flex-col gap-2">
            <Title>You&apos;re signed in on this {device}</Title>
            <Text>Open your bot&apos;s chat to read reports in Safari. This doesn&apos;t turn on notifications.</Text>
          </div>
        )}
      {address && !collapsed && <AwayFromHomeLink />}
    </section>
  );
}
