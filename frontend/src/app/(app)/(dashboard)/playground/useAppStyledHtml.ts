import { useEffect, useMemo, useState } from "react";
import { appStylesFor, getAppStyles, getEmojiFont, type AppStyles } from "@/lib/htmlCard/appStyles";
import { hasEmoji } from "@/lib/ui/emojiFont";
import { fillAppStyles } from "@/app/mockupTags/expand";
import { useMockupTags } from "@/app/mockupTags/useMockupTags";
import { fetchUploadDataUri, fillFramedUploads, framedUploads } from "./api";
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
  const emoji = wanted && hasEmoji(html);
  const [app, setApp] = useState<AppStyles | null | "failed">(null);
  const [emojiCss, setEmojiCss] = useState<string | null>(null);
  useEffect(() => {
    if (!emoji) return;
    let live = true;
    getEmojiFont().then(
      (font) => { if (live) setEmojiCss(font.css); },
      () => { if (live) setEmojiCss(""); }, // the device's emoji
    );
    return () => { live = false; };
  }, [emoji]);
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
  // Uploads inside a mockup's own frames, by path; one that can't be read is left out.
  const framed = useMemo(() => (drawn ? framedUploads(drawn).join(" ") : ""), [drawn]);
  const [pictures, setPictures] = useState<{ framed: string; uris: Map<string, string> } | null>(null);
  useEffect(() => {
    if (!framed) return;
    const controller = new AbortController();
    void Promise.all(framed.split(" ").map(async (path) => [path, await fetchUploadDataUri(path, controller.signal).catch(() => null)] as const))
      .then((read) => {
        if (controller.signal.aborted) return;
        setPictures({ framed, uris: new Map(read.filter((one): one is [string, string] => one[1] !== null)) });
      });
    return () => controller.abort();
  }, [framed]);
  return useMemo(() => {
    if (html == null) return null;
    if (!wanted) return html;
    if (!app || drawn === null || (emoji && emojiCss === null) || (framed && pictures?.framed !== framed)) return null;
    const page = framed && pictures ? fillFramedUploads(drawn, pictures.uris) : drawn;
    if (app === "failed") return fillAppStyles(page, "");
    const used = appStylesFor(app, drawn);
    const styles = emoji ? { ...used, css: `${emojiCss}\n${used.css}` } : used;
    const variables = rootVariables();
    return withAppStyles(fillAppStyles(page, appStyleHead(styles, variables)), styles, variables);
  }, [html, wanted, app, drawn, emoji, emojiCss, framed, pictures]);
}
