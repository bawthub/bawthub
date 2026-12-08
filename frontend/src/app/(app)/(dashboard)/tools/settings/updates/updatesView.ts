/**
 * Settings › Updates view model (TASK-2532). Pure; mirrors the shape the
 * server returns from /api/system/updates.
 */
export type UpdateChannel = "stable" | "preview";
export type UpdateStatus = "unavailable" | "no_eligible_release" | "installed_unknown" | "update_available" | "up_to_date";

export type SkillBundle = { revision: string; skills: string[] };

export type UpdatesView = {
  channel: UpdateChannel;
  installed: string | null;
  status: UpdateStatus;
  latest: { version: string; channel: UpdateChannel; name: string; notes: string; url: string; publishedAt: string | null } | null;
  checkedAt: string;
  feedError: string | null;
  canManage: boolean;
  skills: { app: SkillBundle | null; bridges: { slot: string; backend: string; status: string; bundle: SkillBundle | null }[] } | null;
};

export type Headline = { text: string; tone: "update" | "ok" | "warn" };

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
    default:
      return { text: `Couldn't check for updates. ${view.feedError ?? ""}`.trim(), tone: "warn" };
  }
}

const RELEASES = "https://github.com/bawthub/bawthub/releases";
const VERSION = /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/;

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
