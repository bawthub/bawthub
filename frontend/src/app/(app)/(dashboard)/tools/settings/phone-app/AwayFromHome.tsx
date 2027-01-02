"use client";

import clsx from "clsx";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useAskBot } from "@/app/chat/directMessage/useAskBot";
import { useChatStore } from "@/app/chat/useChatStore";
import ComputerAccessRow from "@/app/computerAccess/ComputerAccessRow";
import { useComputerAccess } from "@/app/start/useComputerAccess";
import type { ComputerAccessRequest } from "@/lib/computerAccess";
import { AWAY_ANCHOR, AWAY_API, AWAY_GUIDE, awayStatus, type AwayPath, type AwayStep, type AwayView } from "@/lib/awayAccess";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { getPalette } from "@/lib/botColorUtils";
import { formatDayTime } from "@/lib/dates";
import { Badge, Button, type BadgeTone } from "@/lib/ui";
import { isAgentBot, useBots, type BotRecord } from "@/lib/useBots";
import LoadError from "../../_components/LoadError";
import { BELOW_NAV, useHashScroll } from "../../_components/useHashScroll";
import { Columns, deviceOf, mainButton } from "./AtHome";
import {
  AccessStep, Actions, ApproveStep, ChangedStep, CheckStep, Code, computerName, FailedStep, Go, LINK, PhoneStep, PrepareStep,
  RoutesStep, ShareStep, SignInStep, Small, Strong, TEST_FROM_WORKS, Title, Warn, WhatTailscaleSees, WorksStep,
} from "./awaySteps";
import { testFromPhone } from "./phoneTest";
import { useAwayAccess } from "./useAwayAccess";

/** Where the switch is once bots are allowed. */
const COMPUTER_ACCESS_PAGE = "/settings/computer-access";
/** How long a bot gets before the page offers the way without it. */
const SLOW_MS = 60_000;

const BADGES: Partial<Record<string, [BadgeTone, string]>> = {
  off: ["neutral", "Not checked"], approve: ["warn", "Waiting for approval"], works: ["good", "Phone check passed"],
  changed: ["bad", "Not working"], broken: ["bad", "Not working"], failed: ["bad", "Not working"], routes: ["warn", "Review needed"],
};

const START = "Set up Tailscale on this computer so I can use BawtHub away from home. Follow “Use it away from home” in the bawthub-setup skill: check for computer access, then run bh away start.";
const STOP = "Turn off the Tailscale you set up for using BawtHub away from home: run bh away stop.";

/** The messages that asked a bot to set this up: what their turns wait for is this setup's own. */
const asked = new Set<string>();
const ours = (request: ComputerAccessRequest) =>
  asked.has(useChatStore.getState().getBotState(request.botId).turnToMessageId[request.turnId]);

/** The bot to ask: a coordinator, as everywhere else, or the first that can use the computer. */
export function helperBot(bots: readonly BotRecord[]): BotRecord | null {
  const able = bots.filter(isAgentBot);
  return able.find((bot) => bot.capabilities?.includes("coordinate")) ?? able[0] ?? null;
}

function Rail({ step, of }: { step: number; of: number }) {
  return (
    <div className="flex items-center gap-2 text-label text-white/60">
      {Array.from({ length: of }, (_, i) => (
        <i key={i} aria-hidden="true" className={clsx("h-1.5 w-1.5 rounded-full", i + 1 < step ? "bg-emerald-300" : i + 1 === step ? "bg-cyan-200 ring-[3px] ring-cyan-300/20" : "bg-white/35")} />
      ))}
      <span className="ml-1">Step {step} of {of}</span>
    </div>
  );
}

/** Settings › Phone app › Away from home. `address` is the one phones open; null when there is none yet. */
export default function AwayFromHome({ address }: { address: string | null }) {
  const away = useAwayAccess();
  const section = useHashScroll(AWAY_ANCHOR, !!away.view || !address);
  return (
    <section ref={section} id={AWAY_ANCHOR} aria-label="Away from home"
      className={`@container ${BELOW_NAV} rounded-xl border border-white/10 bg-white/[0.03] p-3 text-body leading-6 text-white/75 [overflow-wrap:anywhere]`}>
      {!address ? (
        <div className="flex flex-col gap-3">
          <Head badge={BADGES.off} />
          <p>Finish setting up your home address first. Then check your home VPN or set up Tailscale. An HTTPS address alone doesn’t provide remote access.</p>
        </div>
      ) : away.view ? <Steps away={away} view={away.view} address={address} />
        : <div className="flex flex-col gap-3"><Head />{away.failed ? <LoadError what="Away from home" load={away.load} /> : <p className="text-white/50">Checking…</p>}</div>}
    </section>
  );
}

function Head({ badge, children, titleRef }: { badge?: [BadgeTone, string]; children?: ReactNode; titleRef?: React.Ref<HTMLHeadingElement> }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <h2 ref={titleRef} tabIndex={-1} className="text-body font-semibold text-[var(--text-primary)] outline-none">Away from home</h2>
      {badge && <Badge tone={badge[0]}>{badge[1]}</Badge>}
      {children && <div className="ml-auto flex gap-2 @max-[28rem]:ml-0">{children}</div>}
    </div>
  );
}

/** What this device is doing beyond what BawtHub knows: checking a VPN, testing, or a test that failed. */
type Here = { at: "vpn" | "testing" | "failed" | "routes"; path: AwayPath; when?: number } | null;

function Steps({ away, view, address }: { away: ReturnType<typeof useAwayAccess>; view: AwayView; address: string }) {
  const { bots, isLoading } = useBots();
  const colors = useBotColors();
  const { access, mine, dismiss, failed: accessUnknown } = useComputerAccess();
  const askBot = useAskBot();
  const [here, setHere] = useState<Here>(null);
  const [paused, setPaused] = useState(false);
  const [details, setDetails] = useState(false);
  /** When this phone passed, while the page stays open. */
  const [passedAt, setPassedAt] = useState<string | null>(null);
  const [offWifi, setOffWifi] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [found] = useState(Date.now);
  const test = useRef<AbortController | null>(null);
  useEffect(() => () => test.current?.abort(), []);

  const { setup, lastCheck, canManage } = view;
  const status = awayStatus(view);
  const byBot = setup ? setup.path === "bot" : lastCheck?.path === "bot";
  const helper = bots.find((bot) => bot.slug === setup?.botId) ?? helperBot(bots);
  const name = helper?.name ?? "Your bot";
  const botCan = view.botSetup && view.canSignIn && !!helper;
  // The computer must be open to bots before one can start anything.
  const needsAccess = status === "starting" && access?.allowed === false;
  const screen = here?.at ?? (needsAccess ? "access" : status);

  // How long the bot has been asked for without the container showing up.
  const [slowFor, setSlowFor] = useState<string | null>(null);
  const askedAt = status === "starting" && !needsAccess ? setup?.askedAt ?? null : null;
  useEffect(() => {
    if (!askedAt) return;
    const timer = setTimeout(() => setSlowFor(askedAt), Math.max(0, Date.parse(askedAt) + SLOW_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [askedAt]);
  const slow = askedAt !== null && slowFor === askedAt;

  // A new step takes the focus its button had, so the keyboard and screen readers follow.
  const title = useRef<HTMLHeadingElement>(null);
  const last = useRef(screen);
  useEffect(() => {
    if (last.current === screen) return;
    last.current = screen;
    if (document.activeElement === document.body || title.current?.closest("section")?.contains(document.activeElement)) title.current?.focus({ preventScroll: true });
  }, [screen]);

  const run = (work: () => Promise<unknown>) => async () => {
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(err instanceof Error ? err.message : "That didn’t work. Try again.");
    }
  };
  const tell = async (body: string) => {
    const sent = helper ? await askBot(helper, body) : null;
    if (sent && !sent.ok) throw new Error(sent.message);
    return sent?.messageId;
  };
  /** The bot no longer needs the computer for this. What it asked for anything else stays. */
  const dropAsk = async () => {
    const turns = mine.filter(ours).map((request) => request.turnId);
    if (turns.length) await dismiss(turns);
  };
  const go = (step: AwayStep) => run(async () => { await away.setUp(null, step); setHere(null); setPaused(false); });
  const start = run(async () => {
    // A bot has one open question per chat, so this one would join any it already has.
    const alone = !mine.some((request) => request.botId === helper!.slug && !ours(request));
    await away.setUp(helper!.slug, "prepare");
    setHere(null);
    setPaused(false);
    const messageId = await tell(START);
    if (messageId && alone) asked.add(messageId);
  });
  const cancel = run(async () => {
    const running = byBot && view.network && view.network.state !== "absent";
    await away.cancel();
    setPaused(false);
    await dropAsk();
    if (running) await tell(STOP);
  });

  // The test proves nothing from the computer, nor from a phone on another address.
  const onPhone = deviceOf() !== "computer";
  const atAddress = window.location.origin === address;
  const testPath: AwayPath = here?.path ?? setup?.path ?? "vpn";
  const runTest = async () => {
    setError(null);
    const cancelled = new AbortController();
    test.current = cancelled;
    setHere({ at: "testing", path: testPath });
    let at: string | null = null;
    const result = await testFromPhone(async (signal) => { at = (await away.passed(testPath, signal)).lastCheck?.at ?? null; }, cancelled.signal);
    setPassedAt(at);
    setOffWifi(false);
    if (result === "failed") setHere({ at: "failed", path: testPath, when: Date.now() });
    else setHere(result === "passed" ? null : { at: "vpn", path: testPath });
    if (result === "passed") setDetails(true);
    if (result === "on-wifi") setError("This phone is still on Wi-Fi. Turn it off, then test again.");
  };
  const passedHere = passedAt !== null && passedAt === lastCheck?.at;
  /** What a phone presses to get to the test, as its own page stands. */
  const press = onPhone && atAddress ? null
    : setup ? (here?.path === "vpn" ? "Already sharing another address? › Check my VPN" : null)
    : status === "works" ? TEST_FROM_WORKS : "Check my VPN";
  const checkAgain = (path: AwayPath) => () => { setError(null); setHere({ at: "vpn", path }); };

  const secondary = "min-h-11";
  const back = <Button size="lg" className={secondary} onClick={() => { setError(null); setHere(null); }}>Back to Phone app</Button>;
  const later = <Button size="lg" className={secondary} onClick={() => setPaused(true)}>Finish later</Button>;
  const stop = <Button size="lg" className={secondary} onClick={cancel}>Cancel setup</Button>;
  const byMyself = run(async () => { await away.setUp(null, "prepare"); setPaused(false); await dropAsk(); });
  const byHand = (label: string) => <button type="button" className={LINK} onClick={byMyself}>{label}</button>;

  const BOT_STEPS = ["access", "sign_in", "approve", "phone", "check"];
  const HAND_STEPS = ["prepare", "share", "approve", "check"];
  const steps = byBot ? BOT_STEPS : HAND_STEPS;
  const position = steps.indexOf(screen === "starting" ? "access" : screen) + 1;
  const said = byBot && {
    access: "Setup requested. Waiting for permission.",
    starting: `Starting Tailscale on ${computerName(view)}.`,
    sign_in: "Tailscale is running. Waiting for sign-in.",
    approve: `Signed in. Approve ${view.homeRoute ?? "the address"} in Tailscale.`,
    phone: "Approved. Connect your phone next.",
    check: "Ready for the phone test.",
    changed: "The new address needs your approval.",
  }[screen as string];

  if (paused && setup) {
    return <Head badge={BADGES[screen] ?? ["warn", "Not finished"]} titleRef={title}><Button size="lg" className={secondary} onClick={() => setPaused(false)}>Continue</Button></Head>;
  }

  const body = (): ReactNode => {
    if (setup && !canManage && !here) return <p>{byBot ? name : "An admin"} is setting this up. The next steps are an admin’s.</p>;
    switch (screen) {
      case "off": return (
        <>
          <Columns aside={<>
            <Title>Need a home VPN?</Title>
            <p>Tailscale is free for personal use.</p>
            {!canManage ? <p>An admin can set it up here.</p> : view.botSetup && (isLoading || (!access && !accessUnknown)) ? <p className="text-white/50">Checking…</p> : botCan ? (
              <>
                <p>{name} can run Tailscale alongside BawtHub on <Strong>{computerName(view)}</Strong>. You approve access, sign in and install Tailscale on your phone.</p>
                {/* With access already on, no later step says this before the sign-in, so Ask waits until that is known. */}
                {(access ? access.allowed : accessUnknown) && <WhatTailscaleSees />}
                <Actions><Go onClick={start}>Ask {name} to set up Tailscale</Go></Actions>
              </>
            ) : <p>{view.botSetup && helper ? "A bot can do this for you once BawtHub has sign-in turned on. Until then, install" : "Bot setup isn’t available on the computer running BawtHub. Install"} Tailscale on the computer and phone, then follow the steps here.</p>}
            {canManage && byHand("Set it up myself")}
          </>}>
            <Title>Use a VPN to your home</Title>
            <p>We recommend a home VPN for chats and calls when you’re away. Keep BawtHub off the public internet.</p>
            <p>Already use WireGuard, your router’s VPN or Tailscale? If your phone can reach <Strong>{address}</Strong>, you’re done.</p>
            <Actions><Button size="lg" className={secondary} onClick={checkAgain("vpn")}>Check my VPN</Button></Actions>
          </Columns>
          <details>
            <summary className="flex min-h-11 cursor-pointer items-center text-cyan-200/90">Prefer to run your own VPN?</summary>
            <p>WireGuard or TrustTunnel can run at home without a VPN provider. You’ll need a reachable public address and a router port for the VPN only. A shared internet address can prevent this. Never open a port for BawtHub.</p>
          </details>
        </>
      );
      case "access": return (
        <AccessStep view={view} bot={name}>
          <ComputerAccessRow />
          <Actions><Button size="lg" className={secondary} onClick={cancel}>Not now</Button></Actions>
          {byHand("Set up Tailscale without bot access")}
        </AccessStep>
      );
      case "starting": return (
        <div className="flex flex-col items-start gap-2">
          <Title>Waiting for {name}</Title>
          <p>{name} is starting Tailscale on <Strong>{computerName(view)}</Strong>. This page moves on by itself.</p>
          {slow && <Warn>Still waiting for {name} to start Tailscale. You can continue without waiting.</Warn>}
          <Actions>
            {slow && <Go onClick={start}>Ask {name} again</Go>}
            <Link className={LINK} to={`/chat/${encodeURIComponent(setup?.botId ?? helper?.slug ?? "")}`}>Open {name}’s chat</Link>
            {stop}
          </Actions>
          {slow && byHand("Set it up myself")}
        </div>
      );
      case "sign_in": return (
        <SignInStep view={view} bot={name}>
          <Actions>
            {view.canSignIn ? <a className={mainButton} href={`${AWAY_API}/sign-in`} target="_blank" rel="noreferrer">Sign in to Tailscale ↗</a>
              : <p>Only an admin who is signed in can open the sign-in page.</p>}
            {setup && later}
            {setup && stop}
          </Actions>
        </SignInStep>
      );
      case "approve": return (
        <>
          <ApproveStep view={view} bot={byBot ? name : null} />
          <Actions>
            {!byBot && <Go onClick={go("check")}>I approved it</Go>}
            {setup && later}
            {setup && stop}
          </Actions>
        </>
      );
      case "phone": return (
        <PhoneStep address={address}>
          <Actions>
            <Go onClick={run(() => away.setUp(setup!.botId ?? helper?.slug ?? null, "check"))}>My phone is connected</Go>
            {later}
          </Actions>
        </PhoneStep>
      );
      case "prepare": return (
        <>
          <PrepareStep view={view} address={address} />
          <Actions>
            <Go onClick={go("share")}>Both devices are signed in</Go>
            <Button size="lg" className={secondary} onClick={cancel}>Not now</Button>
          </Actions>
        </>
      );
      case "share": return (
        <>
          <ShareStep view={view} address={address} onRoutes={() => setHere({ at: "routes", path: "manual" })} />
          <Actions>
            {view.homeRoute && <Go onClick={go("approve")}>I ran the command</Go>}
            <Button size="lg" className={secondary} onClick={go("prepare")}>Back</Button>
          </Actions>
        </>
      );
      case "routes": return (
        <>
          <RoutesStep view={view} />
          <Actions>
            <Go onClick={checkAgain("vpn")}>Check my VPN</Go>
            <Button size="lg" className={secondary} onClick={() => setHere(null)}>Back</Button>
          </Actions>
        </>
      );
      case "vpn":
      case "check": return (
        <>
          <CheckStep address={address} tailscale={testPath !== "vpn"} onPhone={onPhone} press={press} />
          {onPhone && atAddress ? (
            <label className="flex min-h-11 cursor-pointer items-center gap-2.5">
              <input type="checkbox" className="h-5 w-5 shrink-0 accent-violet-500" checked={offWifi} onChange={(event) => setOffWifi(event.target.checked)} />
              I’m on my phone with Wi-Fi off.
            </label>
          ) : <p role="note" className="text-white/90">{onPhone ? <>Open <Code>{address}</Code> on this phone to run the test.</> : "The test button is on this page when you open it on your phone."}</p>}
          <Actions>
            {onPhone && atAddress && <Go disabled={!offWifi} onClick={() => void runTest()}>Test this phone</Go>}
            {here ? back : <>{later}{stop}</>}
          </Actions>
        </>
      );
      case "testing": return (
        <div className="flex flex-col items-start gap-2" role="status">
          <Title>Checking from this phone…</Title>
          <p>Keep Wi-Fi off and your VPN connected. A new approval can take half a minute or more. We’ll retry automatically.</p>
          <Code>{address}</Code>
          <Actions><Button size="lg" className={secondary} onClick={() => test.current?.abort()}>Cancel test</Button></Actions>
        </div>
      );
      case "failed": return (
        <>
          <FailedStep address={address} tried={formatDayTime(here?.when)} />
          <Actions>
            <Go onClick={checkAgain(testPath)}>Test again</Go>
            <a className={LINK} href={AWAY_GUIDE} target="_blank" rel="noreferrer">Show connection help ↗</a>
          </Actions>
        </>
      );
      case "changed": return (
        <>
          <ChangedStep view={view} found={formatDayTime(found)} />
          {canManage && <Actions>
            {byBot && botCan ? <Go onClick={start}>Old approval removed · Ask {name} to share the new one</Go>
              : <Go onClick={go("share")}>Old approval removed · Review new address</Go>}
          </Actions>}
        </>
      );
      case "broken": return (
        <div className="flex flex-col items-start gap-2">
          <Title>Tailscale stopped on {computerName(view)}</Title>
          <p>Your phone can’t reach BawtHub away from home until it runs again. Your sign-in and approval are kept.</p>
          {canManage && botCan && <Actions><Go onClick={run(() => tell(START))}>Ask {name} to start it</Go></Actions>}
        </div>
      );
      case "works": return details && (
        <WorksStep view={view} address={address} at={formatDayTime(lastCheck!.at)} here={passedHere} onPhone={onPhone}>
          {byBot && canManage && <Small>Computer access stays on for all bots until you turn it off. Turning it off won’t disconnect Tailscale. <Link className="text-cyan-200/90 hover:underline" to={COMPUTER_ACCESS_PAGE}>Manage computer access</Link></Small>}
          <Actions>
            {onPhone && !passedHere ? <Go onClick={checkAgain(lastCheck!.path)}>Test this phone</Go>
              : <Button size="lg" className={secondary} onClick={checkAgain(lastCheck!.path)}>{onPhone ? "Check again" : "Show the test steps"}</Button>}
            {byBot && canManage && helper && <Button size="lg" className={secondary} onClick={run(() => tell(STOP))}>Ask {name} to turn it off</Button>}
          </Actions>
        </WorksStep>
      );
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <Head badge={screen === "works" && !passedHere ? ["good", "Last phone check passed"] : BADGES[screen]} titleRef={title}>
        {screen === "works" && <Button size="lg" className={secondary} aria-expanded={details} onClick={() => setDetails(!details)}>{details ? "Hide details" : "Details"}</Button>}
      </Head>
      {position > 0 && !here && <Rail step={position} of={steps.length} />}
      {said && helper && !here && (
        <div className="flex flex-wrap items-center gap-2">
          <BotChip name={name} palette={getPalette(colors, helper.display_color ?? helper.color)} avatar={helper.avatar} avatarRender={helper.avatar_render} size="sm" variant="plain" />
          <span className="text-label text-white/65" role="status">{said}</span>
        </div>
      )}
      {body()}
      {error && <p role="alert" className="text-amber-200">{error}</p>}
    </div>
  );
}
