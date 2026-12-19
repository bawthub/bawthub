import { useEffect, useMemo, useState } from "react";
import { getAppStyles } from "@/lib/htmlCard/appStyles";
import type { CardAppStyles } from "@/lib/htmlCard/document";
import { rootVariables, wantsAppStyles, withAppStyles } from "./appStyled";

/**
 * An HTML artifact ready for its frame (TASK-3550): unchanged unless it opts
 * into app styles, else with the app stylesheet inserted. Null only while an
 * opted-in artifact waits for the stylesheet; a failure falls back to the
 * plain document.
 */
export function useAppStyledHtml(html: string | null | undefined): string | null {
  const wanted = !!html && wantsAppStyles(html);
  const [app, setApp] = useState<CardAppStyles | null | "failed">(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    getAppStyles().then(
      (value) => { if (live) setApp(value); },
      (error) => {
        console.warn("playground: app styles unavailable; showing the plain artifact", error);
        if (live) setApp("failed");
      },
    );
    return () => { live = false; };
  }, [wanted]);
  return useMemo(() => {
    if (html == null) return null;
    if (!wanted || app === "failed") return html;
    if (!app) return null;
    return withAppStyles(html, app, rootVariables());
  }, [html, wanted, app]);
}
