import { useCallback } from "react";
import { openArtifactPopup } from "@/lib/openArtifactPopup";
import { artifactIdFromLink } from "@/lib/playgroundPath";
import { useRouter } from "@/lib/routing";
import { taskRefFromLink } from "@/lib/taskLink";
import { useTaskModalStore } from "@/lib/useTaskModalStore";

/**
 * Follows a link pressed inside a Playground web page (TASK-4276), as the same
 * link in a chat would: an item or a card opens in place, an app page opens in
 * the app (Back returns to the item), and any other site gets its own tab.
 *
 * The page's own scripts can ask too, as any site's can on a press, so an
 * address is only ever opened: nothing is sent, and Back returns.
 */
export function useOpenFrameLink(): (href: string, from: Element | null) => void {
  const router = useRouter();
  return useCallback((href, from) => {
    // Nothing opens by itself, only while the reader is pressing something.
    if (!navigator.userActivation?.isActive) return;
    let url: URL;
    try { url = new URL(href); } catch { return; }
    if (!/^https?:$/.test(url.protocol)) return;
    const artifactId = artifactIdFromLink(url.href);
    if (artifactId && openArtifactPopup(artifactId, from)) return;
    const taskRef = taskRefFromLink(url.href);
    if (taskRef) useTaskModalStore.getState().openTask(taskRef);
    else if (url.origin === window.location.origin) router.push(url.pathname + url.search + url.hash);
    else window.open(url.href, "_blank", "noopener,noreferrer");
  }, [router]);
}
