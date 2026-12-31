/** What each step of Away from home says (TASK-4777), from its approved design. */
import type { ReactNode } from "react";
import { TEXT_LINK } from "@/app/start/styles";
import { shareCommand, type AwayView } from "@/lib/awayAccess";
import { CopyLine } from "@/lib/ui/CopyLine";
import { busyClick } from "@/lib/pressFeedback";
import { Columns, mainButton } from "./AtHome";

export const GUIDE = "https://github.com/bawthub/bawthub/blob/main/docs/USER_GUIDE.md#away-from-home";
const MACHINES = "https://console.tailscale.com/admin/machines";

export const LINK = `inline-flex min-h-11 w-fit items-center text-left ${TEXT_LINK}`;

export const Title = ({ children }: { children: ReactNode }) => <h3 className="text-reading font-semibold text-white">{children}</h3>;
export const Small = ({ children }: { children: ReactNode }) => <p className="text-label text-white/65">{children}</p>;
export const Warn = ({ children }: { children: ReactNode }) => <p className="text-amber-200">{children}</p>;
export const Strong = ({ children }: { children: ReactNode }) => <b className="font-semibold text-white">{children}</b>;
export const Code = ({ children }: { children: ReactNode }) => <code className="font-mono text-label text-sky-100 [overflow-wrap:anywhere]">{children}</code>;
export const Out = ({ href, children }: { href: string; children: ReactNode }) => (
  <a className={LINK} href={href} target="_blank" rel="noreferrer">{children} ↗</a>
);
/** The buttons of a step; on a narrow card each takes the whole row. */
export const Actions = ({ children }: { children: ReactNode }) => (
  <div className="mt-1 flex w-full flex-wrap items-center gap-2 @max-[28rem]:flex-col @max-[28rem]:items-stretch @max-[28rem]:[&>*]:w-full">{children}</div>
);
/** A step's main button. */
export const Go = ({ onClick, disabled, children }: { onClick: () => unknown; disabled?: boolean; children: ReactNode }) => (
  <button type="button" className={mainButton} disabled={disabled} onClick={(event) => busyClick(event, onClick)}>{children}</button>
);
const List = ({ children }: { children: ReactNode }) => <ol className="list-decimal space-y-1.5 pl-5 marker:font-semibold marker:text-sky-300">{children}</ol>;
const Address = ({ address }: { address: string }) => <div className="w-full"><CopyLine command={address} label="Copy address" /></div>;

/** Where a phone finds the test once one has passed. */
export const TEST_FROM_WORKS = "Details › Test this phone";

/** What the computer is called, where its name is known. */
export const computerName = (view: AwayView) => view.computer || "your BawtHub computer";

export const WhatTailscaleSees = () => (
  <>
    <p>Tailscale sees your account, device names, IP addresses, connection times and how much data moves. It may relay encrypted traffic but can’t read chats or hear calls. Chats and calls don’t go through BawtHub’s servers.</p>
    <Out href="https://tailscale.com/privacy-policy">Tailscale privacy policy</Out>
  </>
);

/** An account made with a work or own-domain email starts on a business trial, not the free plan. */
const FreePlan = () => (
  <Small>New to Tailscale? If your account starts on a trial, switch to the free plan: on Tailscale’s website, open Settings › Billing › Choose a plan and pick Personal ($0). You’ll confirm it’s for non-commercial use.</Small>
);

/** Before bots may use the computer: what the bot will do with it. `children` asks. */
export function AccessStep({ view, bot, children }: { view: AwayView; bot: string; children: ReactNode }) {
  return (
    <Columns aside={children}>
      <Title>{bot} needs computer access</Title>
      <p>{bot} will start Tailscale in a Docker container on <Strong>{computerName(view)}</Strong> and request access to <Code>{view.homeRoute}</Code>. You’ll approve that address separately.</p>
      <WhatTailscaleSees />
    </Columns>
  );
}

export function SignInStep({ view, bot, children }: { view: AwayView; bot: string; children: ReactNode }) {
  return (
    <Columns aside={<>
      <Title>Waiting for sign-in</Title>
      <p>Come back here when you’re done. This page moves on by itself. Don’t send {bot} your password or sign-in link.</p>
    </>}>
      <Title>Sign in to Tailscale</Title>
      <p>Tailscale is running on <Strong>{computerName(view)}</Strong>. You don’t need to install it on the computer.</p>
      <p>Open Tailscale’s sign-in page and connect the device named <Strong>bawthub</Strong>. Use a private network only you belong to.</p>
      <Warn>Others on that network could reach services on {computerName(view)}, not just BawtHub.</Warn>
      {children}
      <FreePlan />
    </Columns>
  );
}

/** `bot` is null when the person set Tailscale up on the computer itself. */
export function ApproveStep({ view, bot }: { view: AwayView; bot: string | null }) {
  return (
    <Columns aside={<>
      <Title>Come back here after saving</Title>
      {bot ? <p>This page moves on by itself once Tailscale has it. {bot} can’t approve this for you. No need to give {bot} your Tailscale password or an admin key.</p>
        : view.system === "windows" ? <Small>For use when signed out of Windows, open Tailscale by the clock and select Preferences › Run unattended.</Small>
        : view.system === "mac" ? <Small>Keep your Mac awake and stay signed in.</Small>
        : <Small>Leave the computer awake and Tailscale running.</Small>}
    </>}>
      <Title>Approve one address in Tailscale</Title>
      <p>In <Strong>Machines</Strong>, choose <Strong>{bot ? "bawthub" : computerName(view)}</Strong>. Under <Strong>Subnets</Strong>, select <Strong>Review</Strong>.</p>
      <p>Select only <Code>{view.homeRoute}</Code>, then <Strong>Save</Strong>.</p>
      <Out href={MACHINES}>Open Tailscale Machines</Out>
    </Columns>
  );
}

export function PhoneStep({ address, children }: { address: string; children: ReactNode }) {
  return (
    <Columns aside={<>
      <Title>Keep your usual address</Title>
      <p>With your phone still on home Wi-Fi, open BawtHub and sign in.</p>
      <Address address={address} />
      {children}
    </>}>
      <Title>Connect your phone</Title>
      <List>
        <li>Install Tailscale from the App Store or Google Play.</li>
        <li>Sign in with the same account as on your computer.</li>
        <li>Allow the VPN connection when your phone asks.</li>
      </List>
      <Out href="https://tailscale.com/download">Get Tailscale</Out>
    </Columns>
  );
}

export function PrepareStep({ view, address }: { view: AwayView; address: string }) {
  return (
    <Columns aside={<><Title>Who can see what</Title><WhatTailscaleSees /></>}>
      <Title>Sign in on both devices</Title>
      <p>Start at home. Open <Strong>{address}</Strong> on your phone over Wi-Fi first.</p>
      <List>
        <li>
          Install Tailscale on <Strong>{computerName(view)}</Strong>.{" "}
          {view.system === "windows" ? "Use Windows, not the BawtHub Linux terminal."
            : view.system === "mac" ? "Use the standalone Mac app."
            : "On Linux, the installer may need your password."}{" "}
          Sign in to a personal network only you use.
        </li>
        <li>On your phone, install Tailscale from the App Store or Google Play. Use the same account and allow the VPN.</li>
      </List>
      <Out href="https://tailscale.com/download">Get Tailscale</Out>
      <FreePlan />
    </Columns>
  );
}

export function ShareStep({ view, address, onRoutes }: { view: AwayView; address: string; onRoutes: () => void }) {
  const host = new URL(address).hostname;
  if (!view.homeRoute) {
    return (
      <div className="flex flex-col items-start gap-2">
        <Title>No home address to share</Title>
        <p><Strong>{host}</Strong> doesn’t point to an address on your home network right now. Check that BawtHub opens at its usual address at home, then come back.</p>
      </div>
    );
  }
  return (
    <Columns aside={<>
      <Title>One step on your computer</Title>
      <p>{view.system === "windows" ? "Use PowerShell in Windows, not WSL."
        : view.system === "mac" ? "Open Terminal on your Mac."
        : "Open Terminal. Check that IP forwarding is on. Enter your password in Terminal, never in BawtHub."}</p>
      <p>Run this on <Strong>{computerName(view)}</Strong> only if Tailscale isn’t already sharing other addresses from it. This replaces the list.</p>
      <div className="w-full"><CopyLine command={shareCommand(view.system, view.homeRoute)} /></div>
      {view.system === "linux" && <Out href="https://tailscale.com/kb/1019/subnets#enable-ip-forwarding">How to turn on IP forwarding</Out>}
      <button type="button" className={LINK} onClick={onRoutes}>Already sharing another address?</button>
      <details className="w-full">
        <summary className="flex min-h-11 cursor-pointer items-center text-cyan-200/90">Check the address yourself</summary>
        <p>Run <Code>ping {host}</Code> on the home computer. Press Ctrl+C. If the address on the first line doesn’t match the one shown, stop and check your home network.</p>
      </details>
    </>}>
      <Title>Share just one address</Title>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
        <dt className="text-white/60">Computer</dt><dd>{computerName(view)}</dd>
        <dt className="text-white/60">BawtHub</dt><dd><Code>{address}</Code></dd>
        <dt className="text-white/60">Address</dt><dd><Code>{view.homeRoute}</Code></dd>
      </dl>
      <p>The <Code>/32</Code> means one address, not your whole home network.</p>
      <Warn>Others on this Tailscale network could reach services on {computerName(view)}, not just BawtHub. Use a network only you belong to.</Warn>
    </Columns>
  );
}

export function RoutesStep({ view }: { view: AwayView }) {
  return (
    <div className="flex flex-col items-start gap-2">
      <Title>Keep your existing routes</Title>
      <p>If <Strong>{computerName(view)}</Strong> already shares other addresses, replacing that list could disconnect other devices. Nothing has been changed.</p>
      <p>Ask the person who manages this network to review access to <Code>{view.homeRoute}</Code>. If your VPN already reaches BawtHub, just test it.</p>
    </div>
  );
}

/** `press` is what opens the test once Away from home is open on the phone; null when it is already there. */
export function CheckStep({ address, tailscale, onPhone, press }: { address: string; tailscale: boolean; onPhone: boolean; press: string | null }) {
  return (
    <Columns aside={<>
      <Title>What the test checks</Title>
      <p>Can {onPhone ? "this" : "your"} phone reach your BawtHub at its usual address?</p>
      <Address address={address} />
      <Small>A check from the computer alone can’t prove the phone works away from home.</Small>
    </>}>
      <Title>Test from your phone</Title>
      <p>{tailscale ? "Keep Tailscale connected on both devices." : "No installation needed. Connect your phone to your home VPN."}</p>
      <List>
        <li>On your phone, open <Strong>Settings › Phone app › Away from home</Strong> in BawtHub while still on Wi-Fi.{press && <> Choose <Strong>{press}</Strong>.</>}</li>
        <li>Turn Wi-Fi off. Leave mobile data and your VPN on.</li>
        <li>Come back to this page on your phone and run the test.</li>
      </List>
    </Columns>
  );
}

export function ChangedStep({ view, found }: { view: AwayView; found: string }) {
  return (
    <Columns aside={<>
      <p>Turn off the old address in Tailscale Machines first. On home Wi-Fi, check the new address, then share and approve it again. Reserving the computer’s address in your router can prevent this.</p>
      <Out href={MACHINES}>Open Tailscale Machines</Out>
    </>}>
      <Title>The computer’s address changed</Title>
      <p>Found at {found}. The name now points to a different address. Your old approval doesn’t cover it.</p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5">
        <dt className="text-white/60">Previously</dt><dd><Code>{view.lastCheck?.route}</Code></dd>
        <dt className="text-white/60">Now</dt><dd><Code>{view.homeRoute}</Code></dd>
      </dl>
    </Columns>
  );
}

export function FailedStep({ address, tried }: { address: string; tried: string }) {
  return (
    <div className="flex flex-col items-start gap-2" role="alert">
      <Title>Your phone couldn’t reach BawtHub</Title>
      <p>Last attempt at {tried} · <Code>{address}</Code></p>
      <List>
        <li>Check that the computer at home is on and awake.</li>
        <li>Reconnect your VPN. If you use Tailscale, check both devices. If a sign-in expired, sign in again.</li>
        <li>If you use Tailscale, check the address in its Machines page. If your computer’s address changed, approve the new one.</li>
      </List>
    </div>
  );
}

/** `here` when this phone is the one that just passed; any other device can't say it works on it. */
export function WorksStep({ view, address, at, here, onPhone, children }: { view: AwayView; address: string; at: string; here: boolean; onPhone: boolean; children: ReactNode }) {
  const path = view.lastCheck?.path;
  return (
    <Columns aside={<>
      <p>{here && "No more setup. "}Keep your home computer awake and your VPN connected when you’re away.</p>
      <details className="w-full">
        <summary className="flex min-h-11 cursor-pointer items-center text-cyan-200/90">How to stop using it</summary>
        <p>Disconnect the VPN on your phone.{path === "vpn" ? "" : ` To stop sharing the Tailscale route, turn it off under Machines › ${path === "bot" ? "bawthub" : computerName(view)} › Subnets. Other services using the route will lose it too.`}</p>
      </details>
      {children}
    </>}>
      {here ? (
        <>
          <h3 className="text-reading font-semibold text-emerald-300">Your phone reached BawtHub</h3>
          <p>{at} · Wi-Fi off, as confirmed on your phone.</p>
        </>
      ) : (
        <>
          <Title>Last phone check passed at {at}</Title>
          <p>{onPhone ? "That may have been another phone. Test this one to be sure it works too."
            : <>To check another phone, open <Strong>Settings › Phone app › Away from home</Strong> on it. Choose <Strong>{TEST_FROM_WORKS}</Strong>.</>}</p>
        </>
      )}
      <Code>{address}</Code>
      <Small>This was a connection test, not a call.{here && " You can turn Wi-Fi back on."}</Small>
    </Columns>
  );
}
