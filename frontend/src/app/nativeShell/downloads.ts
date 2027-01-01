import { inNativeShell, shellCall, shellHas, shellInfo } from "@/lib/nativeShell";
import { notify } from "@/lib/notifications/notify";

/**
 * TASK-4251, TASK-4262: the phone apps' web views have no downloads, so a tapped
 * download link did nothing useful. On the iPhone the file goes to iOS's share
 * sheet, which can save it to Files or send it on. Android's web view can't
 * share; there the app saves it to the phone's Downloads.
 */
export function canShareDownloads(): boolean {
  return inNativeShell() && typeof navigator.share === "function" && typeof navigator.canShare === "function";
}

/** False on Android until the app has answered shellInfo() once. */
export function canDownload(): boolean {
  return shellHas("download") || canShareDownloads();
}

export function dispositionName(header: string | null): string | undefined {
  const encoded = header?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (encoded) {
    try { return decodeURIComponent(encoded); } catch { /* use the plain name */ }
  }
  return header?.match(/filename="?([^";]+)"?/i)?.[1];
}

async function download(href: string, linkName: string): Promise<void> {
  const request = new AbortController();
  try {
    const res = await fetch(href, { credentials: "same-origin", signal: request.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const name = linkName || dispositionName(res.headers.get("content-disposition")) || "file";
    if (shellHas("download")) {
      const type = res.headers.get("content-type")?.split(";")[0].trim() || undefined;
      if (href.startsWith("blob:")) {
        await shellCall("download", { name, type, data: await base64(await res.blob()) });
      } else {
        // The phone fetches it itself, so a big file needn't pass through the page.
        request.abort();
        await shellCall("download", { url: href, name, type });
      }
      return;
    }
    const blob = await res.blob();
    await openSheet(new File([blob], name, { type: blob.type }));
  } catch {
    notify.error("Couldn't get that file. Try again.", { source: "download", dedupeKey: "share-download" });
  }
}

/**
 * Saves a file already in the page's memory, on any device. False when the
 * person closed the phone's share sheet; throws when it couldn't be saved. A
 * browser doesn't say how its download went, so true there means it was started.
 */
export async function saveBlob(blob: Blob, name: string): Promise<boolean> {
  if (inNativeShell()) {
    await shellInfo(); // so shellHas() can answer
    if (shellHas("download")) {
      await shellCall("download", { name, type: blob.type || undefined, data: await base64(blob) });
      return true;
    }
    if (!canShareDownloads()) throw new Error("This version of the app can't save files. Update it, or open BawtHub in a browser.");
    try {
      await navigator.share({ files: [new File([blob], name, { type: blob.type })] });
      return true;
    } catch (error) {
      if ((error as { name?: string } | null)?.name === "AbortError") return false;
      throw new Error("The phone couldn't save the file. Try again.", { cause: error });
    }
  }
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  // The browser reads it just after the click.
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  return true;
}

async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function openSheet(file: File): Promise<void> {
  try {
    await navigator.share({ files: [file] });
  } catch (error) {
    const why = (error as { name?: string } | null)?.name;
    if (why === "AbortError") return; // closed without choosing
    if (why !== "NotAllowedError") throw error;
    // iOS wants a recent tap; a big file can take longer than that to arrive.
    notify.info(`${file.name} is ready.`, {
      source: "download", dedupeKey: "share-download", durationMs: null,
      action: { label: "Save", onClick: () => void openSheet(file).catch(() => {}) },
    });
  }
}

/** Every download link in the app, wherever it is drawn. */
export function connectDownloads(): () => void {
  if (!inNativeShell()) return () => {};
  void shellInfo(); // so shellHas() can answer at the first tap
  const onClick = (event: MouseEvent) => {
    if (!canDownload()) return;
    const link = (event.target as Element | null)?.closest?.<HTMLAnchorElement>("a[download][href]");
    if (!link || new URL(link.href).origin !== window.location.origin) return;
    event.preventDefault();
    void download(link.href, link.download);
  };
  // Capture: links in a bubble stop their clicks from travelling up.
  window.addEventListener("click", onClick, true);
  return () => window.removeEventListener("click", onClick, true);
}
