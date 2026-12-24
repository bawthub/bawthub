import { useEffect, useRef, useState } from "react";

// emoji-mart puts floor(width / EMOJI_BUTTON) emoji in a row; the rows stretch
// to share the width left after the side insets. Those insets take up to 10px
// from each column, so 56 keeps every target at 44px or more on a phone.
const EMOJI_BUTTON = 56;
const EMOJI = 40;

// emoji-mart renders in a shadow root and defaults to its content's width,
// so page classes can't make it fill a popup or enlarge its category tabs.
const PICKER_CSS = `
:host { width: 100%; height: 100%; min-height: 0; --category-icon-size: 24px; --font-size: 16px; }
#nav { padding: 0; }
#nav button { min-height: 48px; align-items: center; }
#nav .bar { bottom: 0; }
/* Nine 44px tabs need 396px. Below that they wrap 5 + 4, and the marker, which
   only slides along one row, is drawn on the selected tab instead. */
#root { container-type: inline-size; }
@container (width < 396px) {
  #nav > .flex { flex-wrap: wrap; justify-content: center; }
  #nav button { flex: 0 0 20%; position: relative; }
  #nav .bar { display: none; }
  #nav button[aria-selected]::after {
    content: ""; position: absolute; inset: auto 0 0; height: 3px;
    border-radius: 3px 3px 0 0; background: rgb(var(--em-rgb-accent));
  }
}
/* Equal insets whether the scrollbar takes space or floats over the emoji. */
.scroll { padding-inline: 4px; scrollbar-gutter: stable both-edges; }
.category > div > .flex { display: grid; grid-template-columns: repeat(var(--columns), minmax(0, 1fr)); }
.category > div > .flex > * { width: 100% !important; }
.search input[type="search"] { min-height: 44px; font-size: 16px; }
.search .delete { width: 44px; height: 44px; right: 0; align-items: center; justify-content: center; }
`;

// The picker's default is this sheet on a public CDN. Ours leaves out the 31
// pictures that aren't Twitter's (see third-party-notices/twemoji.txt); the
// picker's emoji data lists none of them.
const EMOJI_SHEET = new URL("../../assets/emoji/twitter-64.webp", import.meta.url).href;

/**
 * The avatar emoji picker, used everywhere an avatar can be an emoji. Fills
 * the box `className` gives it, which must set a height. The emoji set is
 * several MB, so it loads when the picker opens.
 */
export function EmojiPicker({ onPick, className }: { onPick: (emoji: string) => void; className: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const onPickRef = useRef(onPick);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  useEffect(() => { onPickRef.current = onPick; }, [onPick]);

  useEffect(() => {
    let picker: HTMLElement | null = null;
    let cancelled = false;
    // The same column count emoji-mart works out, for the row grid above.
    const resize = new ResizeObserver(([entry]) => {
      picker?.style.setProperty("--columns", String(Math.max(1, Math.floor(entry.contentRect.width / EMOJI_BUTTON))));
    });
    void Promise.all([import("emoji-mart"), import("@emoji-mart/data/sets/14/twitter.json")]).then(
      ([{ Picker }, data]) => {
        if (cancelled || !hostRef.current) return;
        const element = new (Picker as unknown as new (props: object) => HTMLElement)({
          data: data.default,
          theme: "dark",
          set: "twitter",
          getSpritesheetURL: () => EMOJI_SHEET,
          previewPosition: "none",
          skinTonePosition: "none",
          dynamicWidth: true,
          emojiButtonSize: EMOJI_BUTTON,
          emojiSize: EMOJI,
          onEmojiSelect: (emoji: { native: string }) => onPickRef.current(emoji.native),
        });
        const style = document.createElement("style");
        style.textContent = PICKER_CSS;
        element.shadowRoot?.append(style);
        hostRef.current.append(element);
        picker = element;
        resize.observe(element);
        setState("ready");
      },
    ).catch(() => { if (!cancelled) setState("failed"); });
    return () => { cancelled = true; resize.disconnect(); picker?.remove(); };
  }, []);

  return (
    <div className={`relative min-w-0 ${className}`}>
      <div ref={hostRef} className="h-full" />
      {state === "loading" && <p role="status" className="absolute inset-x-0 top-0 p-3 text-body text-white/65">Loading emoji…</p>}
      {state === "failed" && <p role="alert" className="absolute inset-x-0 top-0 p-3 text-body text-red-200">Couldn&apos;t load the emoji. Close and reopen to retry, or type an emoji instead.</p>}
    </div>
  );
}
