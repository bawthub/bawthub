import type { ComputerAccess, ComputerHost } from "@/lib/computerAccess";

/**
 * What the switch says about itself (TASK-4785). `legacy` is an install from
 * before the choice existed: access is on and nobody ever approved it.
 */
export type AccessKind = "fresh" | "legacy" | "on" | "off";

export const accessKind = ({ allowed, decided }: Pick<ComputerAccess, "allowed" | "decided">): AccessKind =>
  allowed ? (decided ? "on" : "legacy") : decided ? "off" : "fresh";

const INSTALLER = "the account that installed BawtHub";

/**
 * What access off leaves alone. This and `uses` follow what llm-bawt refuses
 * then (agent_bridge/computer_lock.py). Bots still run programs in their walled
 * off workspace, so `uses` always says where.
 */
export const STILL_WORKS = "Chat, calls, web search, memory, task tracking, Playground, and files and commands in the bots’ own workspace";

/** The computer by name, or in words that hold on any device this is read on. */
function computerOf(host: ComputerHost | undefined): string {
  if (host?.computer) return host.computer;
  if (host?.system === "windows") return "the Windows PC running BawtHub";
  return host?.system === "mac" ? "the Mac running BawtHub" : "the computer running BawtHub";
}

export interface AccessWording {
  /** What bots sign in to: on Windows that is WSL, not the PC itself. */
  target: string;
  /** What bots can do only with access, as things a person would ask for. */
  uses: string[];
  /** The widest thing access gives, shown before the choice. */
  scope: string;
  /** The rest of it, under Details. */
  details: string[];
}

export function accessWording(host: ComputerHost | undefined): AccessWording {
  const computer = computerOf(host);
  const account = host?.account ?? null;
  const risk = "A bot tricked by a web page or a repo could get at your saved API keys and logins.";
  const powers = "Bots can read, change or delete files, run programs and reach other devices on the network.";
  const uses = [
    `Work on your files and projects on ${computer}`,
    "Install and run programs there",
    "Update, restart and fix BawtHub",
    "Click links and fill in forms in a browser",
    "Reach other devices on your home network",
  ];
  if (host?.system === "windows") {
    // Which rights depends on how BawtHub’s Linux was last started, so say the most it can be (TASK-5087).
    return {
      target: `BawtHub’s Linux system (WSL) on ${computer}`,
      uses,
      scope: `The risk: this can also give bots full administrator rights on ${computer}, without Windows asking you.`,
      details: [
        `Bots sign in to BawtHub’s Linux system (WSL) on ${computer}${account ? ` as ${account}` : ""}. From there they can open Windows files and run Windows programs.`,
        `${powers} Docker can give bots control of the Linux system.`, risk,
      ],
    };
  }
  const mac = host?.system === "mac";
  return {
    target: `${computer} as ${account ?? INSTALLER}`,
    // A bot can set up Tailscale only where BawtHub runs on Linux itself.
    uses: host?.system === "linux" ? [...uses, `Set up Tailscale on ${computer} for phone access away from home`] : uses,
    scope: mac ? `The risk: bots can change or delete files as ${account ?? INSTALLER}.` : `The risk: Docker can give bots full control of ${computer}.`,
    details: [
      `Bots sign in as ${account ? `${account}, ${INSTALLER}` : INSTALLER}${host?.computer ? ` on ${computer}` : ""}. They have that account’s permissions.`,
      mac ? `${powers} Docker can also give bots access to folders shared with Docker Desktop.` : powers, risk,
    ],
  };
}

/** "Rook", "Rook and Ada", "Rook, Ada and Ed". */
export function listNames(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
