/**
 * Dev-only guard for the app entry (TASK-2300). When a publish moves the
 * shared checkout under an open dev tab, Vite can re-execute main.tsx in the
 * same page. Running createRoot a second time on #root mounts React twice and
 * lands in RootErrorBoundary. Instead, the second execution reloads the page
 * once; the reloaded page starts without the marker, so it cannot loop.
 */
const MOUNTED_KEY = "__bawthubEntryMounted";

type EntryWindow = { [MOUNTED_KEY]?: boolean; location: { reload: () => void } };

/** Returns true when this execution should mount the app. */
export function claimEntryMount(win: EntryWindow, isDevHot: boolean): boolean {
  if (!isDevHot) return true;
  if (win[MOUNTED_KEY]) {
    win.location.reload();
    return false;
  }
  win[MOUNTED_KEY] = true;
  return true;
}
