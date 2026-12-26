import { useEffect, useMemo, useState } from "react";
import { getAppStyles } from "@/lib/htmlCard/appStyles";
import type { CardAppStyles } from "@/lib/htmlCard/document";
import { fillAppStyles } from "@/app/mockupTags/expand";
import { useMockupTags } from "@/app/mockupTags/useMockupTags";
import { appStyleHead, rootVariables, wantsAppStyles, withAppStyles } from "./appStyled";

/**
 * An HTML artifact ready for its frame (TASK-3550): unchanged unless it opts
 * into app styles, else with the app stylesheet inserted. Null only while an
 * opted-in artifact waits for the stylesheet; a failure falls back to the
 * plain document. Its `<bh-…>` tags become real app components (TASK-3876),
 * drawn for a phone when the frame is `phone`-wide.
 */
export function useAppStyledHtml(html: string | null | undefined, phone = false): string | null {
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
  const drawn = useMockupTags(wanted ? html : null, phone);
  return useMemo(() => {
    if (html == null) return null;
    if (!wanted) return html;
    if (!app || drawn === null) return null;
    if (app === "failed") return fillAppStyles(drawn, "");
    const variables = rootVariables();
    return withAppStyles(fillAppStyles(drawn, appStyleHead(app, variables)), app, variables);
  }, [html, wanted, app, drawn]);
}
