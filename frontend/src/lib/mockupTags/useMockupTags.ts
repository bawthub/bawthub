import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { PreferencesContext } from "@/lib/preferences";
import { expandPage, hasMockupTags, type RenderTag } from "./expand";

/**
 * App-styled HTML with its `<bh-…>` tags drawn (TASK-3876). HTML without tags
 * comes back as is; null only while the components load. If they can't load,
 * every tag shows a note instead of blank space.
 * `phone`: the page's frame is phone-wide (see `expandPage`).
 */
export function useMockupTags(html: string | null | undefined, phone = false): string | null {
  const client = useQueryClient();
  // Read once when the components load: a later preference edit mustn't reload the page's frames.
  const preferences = useRef(useContext(PreferencesContext));
  const wanted = !!html && hasMockupTags(html);
  const [render, setRender] = useState<RenderTag | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    import("./tags").then(
      ({ createRenderTag }) => { if (live) setRender(() => createRenderTag(client, preferences.current)); },
      (error) => {
        console.warn("mockup tags: components unavailable", error);
        if (live) setRender(() => () => { throw new Error("couldn't load; reopen the page"); });
      },
    );
    return () => { live = false; };
  }, [wanted, client]);
  return useMemo(() => {
    if (html == null) return null;
    if (!wanted) return html;
    return render ? expandPage(html, render, phone) : null;
  }, [html, wanted, render, phone]);
}
