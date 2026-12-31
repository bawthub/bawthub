import { failureInWords } from "@/lib/requestError";
import type { ShellInfo } from "@/lib/nativeShell";

/** The Android app this server offers (`/api/shell/app`). */
export interface AppBuild {
  available: boolean;
  versionName?: string;
  versionCode?: number;
  builtAt?: string;
  size?: number;
  /** The viewer has a live sign-in made on a phone. */
  phoneSignedIn?: boolean;
}

async function fetchBuild(): Promise<AppBuild> {
  const res = await fetch("/api/shell/app", { credentials: "same-origin" });
  if (!res.ok) throw failureInWords(res, new Error("Couldn't check the phone app."));
  return (await res.json()) as AppBuild;
}

export const appBuildQuery = { queryKey: ["shell-app-build"], queryFn: fetchBuild };

/** The installed app against the offered one; it reports only its version name. Below 0: there is an update. */
export function versusOffered(shell: ShellInfo, build: AppBuild): number {
  return shell.appVersion.localeCompare(build.versionName ?? "", undefined, { numeric: true });
}
