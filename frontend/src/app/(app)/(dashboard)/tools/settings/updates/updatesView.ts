/** Settings › Updates view model (TASK-2532). Pure. */
import type { SkillBundles, UpdateChannel, UpdateStatus } from "@/lib/wire/settings";

export type UpdatesView = {
  channel: UpdateChannel;
  installed: string | null;
  status: UpdateStatus;
  latest: { version: string; channel: UpdateChannel; name: string; notes: string; url: string; publishedAt: string | null } | null;
  /** Null when GitHub was never asked. */
  checkedAt: string | null;
  /** The server asks GitHub once a day by itself. */
  autoCheck: boolean;
  feedError: string | null;
  canManage: boolean;
  skills: SkillBundles | null;
  /** Voice calls going on now, which an update ends; sent only to who may update. */
  liveCalls?: number;
  /** The host update runner (TASK-2924); absent from servers older than it. */
  upgrade?: UpgradeRunner;
  /** This install's address (TASK-3040); absent from older servers. */
  address?: AddressInfo;
};

export type AddressInfo = {
  origin: string | null;
  managed: boolean;
  suffix: string | null;
  label: string | null;
  canRename: boolean;
  /** Renaming here needs sign-in on; the installer can rename meanwhile. */
  renameNeedsSignIn?: boolean;
};

export type UpgradeRunState = "running" | "updated" | "renamed" | "rolled_back" | "failed" | "refused";
export type UpgradeRunner = {
  available: boolean;
  pending: boolean;
  /** Which request is pending; absent from servers older than TASK-3040. */
  pendingAction?: "update" | "rename";
  last: {
    state: UpgradeRunState;
    /** Absent from older servers, meaning "update". */
    action?: "update" | "rename";
    /** The new address after a rename. */
    name?: string | null;
    version: string | null;
    startedAt: string | null;
    finishedAt: string | null;
    message: string | null;
    log: string | null;
  } | null;
};

export type UpgradePanel =
  | { kind: "unavailable" }
  | { kind: "in_progress"; version: string | null; text: string }
  | { kind: "idle"; offer: string | null; result: { text: string; tone: Headline["tone"]; log: string | null } | null };

/**
 * What the Update card shows. An update in progress wins; otherwise the last
 * result (kept until the next run) and, when a newer release is confirmed,
 * the offer to install it.
 */
export function upgradePanel(view: Pick<UpdatesView, "status" | "latest" | "upgrade">): UpgradePanel {
  const runner = view.upgrade;
  if (!runner?.available) return { kind: "unavailable" };
  // A rename (TASK-3040) shows in the Address card, not here.
  const last = runner.last?.action === "rename" ? null : runner.last;
  const pending = runner.pending && runner.pendingAction !== "rename";
  if (pending || last?.state === "running") {
    const version = last?.state === "running" ? last.version : view.latest?.version ?? null;
    return {
      kind: "in_progress",
      version,
      text: pending && last?.state !== "running"
        ? "Starting the update…"
        : `Updating to ${version ?? "the new release"}. BawtHub restarts during the update; this page reconnects and shows the result.`,
    };
  }
  const offer = view.status === "update_available" && view.latest && VERSION.test(view.latest.version) ? view.latest.version : null;
  let result: { text: string; tone: Headline["tone"]; log: string | null } | null = null;
  if (last) {
    const tone: Headline["tone"] = last.state === "updated" ? "ok" : "warn";
    const fallback = last.state === "updated" ? `Updated to ${last.version ?? "the new release"}.`
      : last.state === "rolled_back" ? "The update did not start, so BawtHub went back to the version you had."
      : last.state === "refused" ? "The update request was refused."
      : "The update failed.";
    result = { text: last.message ?? fallback, tone, log: last.state === "updated" ? null : last.log };
  }
  return { kind: "idle", offer, result };
}

/** What the confirmation says about calls going on now, or null. */
export function liveCallWarning(liveCalls: number | undefined): string | null {
  if (!liveCalls) return null;
  return liveCalls === 1 ? "A voice call is going on. Updating now ends it." : `${liveCalls} voice calls are going on. Updating now ends them.`;
}

export type AddressPanel = {
  /** The address to show and copy, or null when the server doesn't know it. */
  origin: string | null;
  /** The address works only on the BawtHub computer itself (localhost). */
  thisComputerOnly: boolean;
  canRename: boolean;
  /** A rename the runner is doing or about to do. */
  renaming: boolean;
  /** The last rename's result, kept until the next run. */
  result: { text: string; tone: Headline["tone"]; next: string | null } | null;
};

/** Turns on the free HTTPS name, which phones and other computers can open. */
export const PHONE_ACCESS_COMMAND = "bash ~/bawthub/deploy/install.sh configure --managed-https";

function isThisComputer(origin: string | null | undefined): boolean {
  try {
    const host = new URL(origin ?? "").hostname;
    return host === "localhost" || host.endsWith(".localhost") || host === "[::1]" || host === "0.0.0.0" || /^127\./.test(host);
  } catch {
    return false;
  }
}

/**
 * What the Address card shows (TASK-3040). `pageOrigin` is the address this
 * page was opened at: when the install only knows itself as localhost, a page
 * open at a network address proves that one works from other devices.
 */
export function addressPanel(view: Pick<UpdatesView, "address" | "upgrade">, pageOrigin?: string): AddressPanel {
  const address = view.address;
  const runner = view.upgrade;
  const last = runner?.last?.action === "rename" ? runner.last : null;
  const renaming = !!runner?.available &&
    ((runner.pending && runner.pendingAction === "rename") || last?.state === "running");
  let result: AddressPanel["result"] = null;
  if (last && last.state !== "running") {
    // Only a name under this install's own domain is offered as a link.
    const domain = address?.suffix ?? null;
    const next = last.state === "renamed" && last.name && domain &&
      /^https:\/\/[a-z0-9-]+(\.[a-z0-9.-]+)(?::\d{1,5})?$/.test(last.name) &&
      last.name.slice(last.name.indexOf(".")) === domain ? last.name : null;
    // Already on the new address: nothing left to open.
    const moved = next !== null && next !== address?.origin;
    result = last.state === "renamed"
      ? { text: last.message ?? `This computer's address is now ${next ?? "changed"}.`, tone: "ok", next: moved ? next : null }
      : { text: last.message ?? "The address couldn't be changed.", tone: "warn", next: null };
  }
  const local = isThisComputer(address?.origin);
  const origin = local && pageOrigin && !isThisComputer(pageOrigin) ? pageOrigin : address?.origin ?? null;
  return { origin, thisComputerOnly: isThisComputer(origin), canRename: !!address?.canRename && !renaming, renaming, result };
}

/**
 * The address a phone can use: https and not this computer's own, since the
 * phone app refuses anything else. Null when there is none yet; undefined
 * until the install's address is known.
 */
export function phoneAddress(view: Pick<UpdatesView, "address"> | undefined, pageOrigin: string): string | null | undefined {
  const usable = [view?.address?.origin, pageOrigin].find((origin) => origin?.startsWith("https://") && !isThisComputer(origin));
  return usable ?? (view ? null : undefined);
}

/** Client-side label check matching the name service's rule, for instant feedback. */
export function labelProblem(label: string): string | null {
  if (!label) return null;
  if (!/^[a-z0-9-]*$/.test(label)) return "Use lowercase letters, digits and hyphens.";
  if (!/^[a-z]/.test(label)) return "Start with a letter.";
  if (label.length < 3) return "At least 3 characters.";
  if (label.length > 30) return "At most 30 characters.";
  if (label.endsWith("-") || label.includes("--")) return "Hyphens go between letters or digits, one at a time.";
  if (label.startsWith("i-") || label.startsWith("xn-")) return "That prefix is reserved.";
  return null;
}

export type Headline = { text: string; tone: "update" | "ok" | "warn" };

const VERSION = /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/;

export function updateHeadline(view: Pick<UpdatesView, "status" | "installed" | "latest" | "channel" | "feedError">): Headline {
  const channel = view.channel === "preview" ? "preview" : "stable";
  switch (view.status) {
    case "update_available":
      return { text: view.latest ? `BawtHub ${view.latest.version} is available.` : "A newer BawtHub is available.", tone: "update" };
    case "up_to_date":
      return { text: `You're on the newest ${channel} release.`, tone: "ok" };
    case "installed_unknown":
      // Never claim "up to date" without knowing what is installed.
      return { text: "This installation doesn't report its version (a development build or an older release), so it can't be compared.", tone: "warn" };
    case "no_eligible_release":
      return { text: `No signed ${channel} release has been published yet.`, tone: "ok" };
    case "not_checked":
      return { text: "Not checked for updates yet.", tone: "ok" };
    default:
      return { text: `Couldn't check for updates. ${view.feedError ?? ""}`.trim(), tone: "warn" };
  }
}

const RELEASES = "https://github.com/bawthub/bawthub/releases";

/**
 * The supported update commands, for the two install kinds, only when a newer
 * release is confirmed. The installer is that release's own (a preview
 * included). Otherwise there is nothing safe to copy: an older candidate
 * (a preview install on Stable) or GitHub's "latest" could move the install
 * backwards, since the installer rewrites its managed files.
 */
export function updateCommands(view: Pick<UpdatesView, "status" | "latest">): { label: string; command: string }[] {
  const version = view.latest?.version;
  if (view.status !== "update_available" || !version || !VERSION.test(version)) return [];
  const installer = `${RELEASES}/download/v${version}/install.sh`;
  return [
    { label: "Installed with the install line (most installs)", command: `curl -fsSL ${installer} | bash -s -- update` },
    { label: "Installed from a Git checkout", command: "bash deploy/install.sh update" },
  ];
}
