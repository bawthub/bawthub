import { useCallback, useEffect, useState } from "react";
import { desktopInvoke, type TauriInvoke } from "@/lib/desktopMode";

/**
 * TASK-3803: the desktop avatar app's optional check for new versions. The app
 * does the work (desktop/avatar-overlay/src-tauri/src/updates.rs); this is what
 * the window shows. Apps from before it lack the commands, so `status` stays
 * null and the page shows none of it.
 */
export interface DesktopAppStatus {
  /** The installed version. */
  version: string;
  /** "Check for updates when it opens". */
  auto: boolean;
}

export type DesktopUpdateNotice =
  | { kind: "available"; version: string }
  | { kind: "installing"; version: string }
  /** The install didn't happen; the installed version still works. */
  | { kind: "failed"; version: string }
  | { kind: "checking" }
  | { kind: "current" }
  | { kind: "check-failed" };

export function noticeText(notice: DesktopUpdateNotice, installed: string): string {
  switch (notice.kind) {
    case "available": return `Version ${notice.version} is out. You have ${installed}.`;
    case "installing": return `Downloading ${notice.version}. The avatar closes and reopens by itself.`;
    case "failed": return `Version ${notice.version} didn't install. ${installed} still works.`;
    case "checking": return "Checking for updates…";
    case "current": return `You have the newest version (${installed}).`;
    case "check-failed": return "Couldn't check for updates. Try again when you're online.";
  }
}

/** What to show when the window opens: a failed install first, then a newer version. */
export async function openingNotice(invoke: TauriInvoke): Promise<{ status: DesktopAppStatus; notice: DesktopUpdateNotice | null } | null> {
  const raw = await invoke("update_status").catch(() => null) as { version?: unknown; auto?: unknown; failed?: unknown } | null;
  if (typeof raw?.version !== "string") return null;
  const status = { version: raw.version, auto: raw.auto !== false };
  if (typeof raw.failed === "string") return { status, notice: { kind: "failed", version: raw.failed } };
  // Being offline is not worth a word here; the app's log has the reason.
  const version = await invoke("check_update", { manual: false }).catch(() => null);
  return { status, notice: typeof version === "string" ? { kind: "available", version } : null };
}

/**
 * "Check now" and "Update", one at a time: while either runs, asking for
 * another does nothing, so its notice stays and nothing downloads twice.
 */
export function updateActions(invoke: () => TauriInvoke | null, show: (notice: DesktopUpdateNotice) => void) {
  let busy = false;
  const run = async (during: DesktopUpdateNotice, work: (invoke: TauriInvoke) => Promise<DesktopUpdateNotice | null>, failed: DesktopUpdateNotice) => {
    const app = invoke();
    if (busy || !app) return;
    busy = true;
    show(during);
    const after = await work(app).catch(() => failed);
    busy = false;
    if (after) show(after);
  };
  return {
    checkNow: () => run({ kind: "checking" }, async (app) => {
      const version = await app("check_update", { manual: true });
      return typeof version === "string" ? { kind: "available", version } : { kind: "current" };
    }, { kind: "check-failed" }),
    /** Settles only when it failed: a successful install closes this window. */
    install: (version: string) => run({ kind: "installing", version }, async (app) => {
      await app("install_update");
      return null;
    }, { kind: "failed", version }),
  };
}

export function useDesktopUpdate() {
  const [status, setStatus] = useState<DesktopAppStatus | null>(null);
  const [notice, setNotice] = useState<DesktopUpdateNotice | null>(null);
  const [{ checkNow, install }] = useState(() => updateActions(desktopInvoke, setNotice));
  const busy = notice?.kind === "checking" || notice?.kind === "installing";

  useEffect(() => {
    const invoke = desktopInvoke();
    if (!invoke) return;
    let gone = false;
    void openingNotice(invoke).then((r) => {
      if (gone || !r) return;
      setStatus(r.status);
      setNotice((now) => now ?? r.notice);
    });
    return () => { gone = true; };
  }, []);

  const setAuto = useCallback((on: boolean) => {
    setStatus((s) => s && { ...s, auto: on });
    void desktopInvoke()?.("set_update_check", { on }).catch(() => setStatus((s) => s && { ...s, auto: !on }));
  }, []);

  /** Close the notice; for an offered version, "Later" until the next one. */
  const dismiss = useCallback(() => {
    if (notice?.kind === "available" || notice?.kind === "failed") {
      void desktopInvoke()?.("skip_update", { version: notice.version }).catch(() => {});
    }
    setNotice(null);
  }, [notice]);

  return { status, notice, busy, checkNow, setAuto, install, dismiss };
}
