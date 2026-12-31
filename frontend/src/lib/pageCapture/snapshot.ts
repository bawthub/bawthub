/**
 * Copies a page as inert markup that draws the same without its stylesheets or
 * scripts (TASK-4097), for `image.ts` to turn into one picture.
 *
 * `capturePage` is sent into sandboxed frames as source text, so it must stay
 * self-contained: no imports, and nothing from this module's scope. Frames in
 * a sandbox can't read each other, so each one copies itself and answers its
 * parent; the message shapes are in `listener.ts`.
 *
 * Every copied element starts from `all: initial` and carries only the
 * computed values that differ from it, so neither the browser's defaults nor
 * the picture's own size (media queries, vh) can change the layout.
 */
export type PageSnapshot = {
  html: string;
  css: string;
  /** `@font-face` rules with their files inlined; the same rule may come from several frames. */
  fonts: string[];
  width: number;
  height: number;
  /** Pictures this page wasn't allowed to read: `token` stands in the markup for the bytes at `url`. */
  pending: { token: string; url: string }[];
  /** Things that couldn't be copied at all. */
  missing: number;
};

export type CaptureArgs = {
  /** Keeps class names, ids and tokens apart when frames are put together. */
  prefix: string;
  /** Answer the parent frame under this id. */
  id?: string;
  /** This function's own source, for frames inside this one. */
  source?: string;
  /** Appended to a nested page that has no listener of its own. */
  listener?: string;
  /** Copy one element of the page instead of the whole document. */
  root?: HTMLElement;
};

export async function capturePage(args: CaptureArgs): Promise<PageSnapshot | null> {
  const { prefix, id, source, listener, root } = args;
  const reply = (body: object) => { if (id) (window as typeof window & { __bhViewer: Window }).__bhViewer.postMessage({ type: "playground:captured", id, ...body }, "*"); };
  reply({ started: true });

  /** Wait for something, but no longer than `ms`. */
  const atMost = async (ms: number, work: Promise<unknown>): Promise<void> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([work, new Promise((resolve) => { timer = setTimeout(resolve, ms); })]);
    } finally {
      clearTimeout(timer);
    }
  };
  const px = (value: string) => parseFloat(value) || 0;
  const SVG = "http://www.w3.org/2000/svg";
  let missing = 0;

  /** A file as a data: URL, or null when this page may not read it. */
  const readFile = async (url: string): Promise<string | null> => {
    if (url.startsWith("data:")) return url;
    // The copy the page showed may be cached without the header that allows reading it.
    for (const cache of ["default", "reload"] as const) {
      const stop = new AbortController();
      const timer = setTimeout(() => stop.abort(), 10_000);
      try {
        const response = await fetch(url, { cache, signal: stop.signal });
        if (!response.ok) return null;
        const blob = await response.blob();
        return await new Promise<string | null>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
          reader.onerror = () => resolve(null);
          reader.readAsDataURL(blob);
        });
      } catch { /* try the network, then give up */ } finally {
        clearTimeout(timer);
      }
    }
    return null;
  };

  /** Ask a frame for its own copy; null when it can't answer. */
  const askFrame = (frame: HTMLIFrameElement, name: string, ackMs: number): Promise<PageSnapshot | null> => new Promise((resolve) => {
    const target = frame.contentWindow;
    if (!target || !source) return resolve(null);
    let timer = setTimeout(() => finish(null), ackMs);
    const finish = (value: PageSnapshot | null) => {
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(value);
    };
    const onMessage = (event: MessageEvent) => {
      const data = event.data;
      if (event.source !== target || !data || data.type !== "playground:captured" || data.id !== name) return;
      if (data.started) {
        clearTimeout(timer);
        timer = setTimeout(() => finish(null), 30_000);
      } else finish(data.snapshot || null);
    };
    window.addEventListener("message", onMessage);
    target.postMessage({ type: "playground:capture", id: name, prefix: name, source, listener }, "*");
  });

  /** A page's own frame without a listener is loaded again off screen with one. */
  const captureFrame = async (frame: HTMLIFrameElement, name: string): Promise<PageSnapshot | null> => {
    const answer = await askFrame(frame, name, 500);
    const page = frame.getAttribute("srcdoc");
    if (answer || !page || !listener) return answer;
    const copy = document.createElement("iframe");
    for (const attr of Array.from(frame.attributes)) if (attr.name === "sandbox" || attr.name === "referrerpolicy") copy.setAttribute(attr.name, attr.value);
    // Unseen, but in the window: a page out of view never draws what waits to be scrolled to.
    copy.style.cssText = `position:fixed;left:0;top:0;opacity:0;pointer-events:none;border:0;width:${frame.clientWidth}px;height:${frame.clientHeight}px`;
    copy.srcdoc = page.replace(/^(?:\s|<!--[\s\S]*?-->|<!doctype\b[^>]*>)*/i, (start) => start + listener);
    const loaded = new Promise<null>((resolve) => { copy.onload = () => resolve(null); });
    document.body.append(copy);
    try {
      await atMost(10_000, loaded);
      return await askFrame(copy, name, 1_000);
    } finally {
      copy.remove();
    }
  };

  const copyPage = async (): Promise<PageSnapshot> => {
    const page = root || document.documentElement;
    const overflowing = (el: Element) => el.scrollHeight - el.clientHeight;
    /** An app-like page scrolls a panel instead of itself; the picture shows all of it. */
    const isPanel = (el: Element) => overflowing(el) > 1 && el.clientHeight >= innerHeight / 2 && el.clientWidth >= innerWidth / 2
      && /auto|scroll/.test(getComputedStyle(el).overflowY);

    const frames = new Map<Element, PageSnapshot | null>();
    const visible = Array.from(page.querySelectorAll("iframe")).filter((frame) => frame.clientWidth && frame.clientHeight);
    const places = new Map<Element, [number, number]>();
    const scroll = (el: Element, left: number, top: number) => el.scrollTo({ left, top, behavior: "instant" });
    const drawn = () => atMost(100, new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); }));
    try {
      if (!root) {
        // Pages often draw a part only once it's scrolled to, so go past all of it first.
        const scrollers = new Set([document.scrollingElement || page, ...[document.body, ...Array.from(document.body.querySelectorAll("*"))].filter(isPanel)]);
        for (const frame of visible) for (let up = frame.parentElement; up; up = up.parentElement) places.set(up, [up.scrollLeft, up.scrollTop]);
        for (const el of scrollers) places.set(el, [el.scrollLeft, el.scrollTop]);
        const until = Date.now() + 5_000;
        for (const el of scrollers) {
          const step = Math.max(100, Math.min(el.clientHeight, innerHeight) * 0.6);
          for (let top = 0; top < overflowing(el) && Date.now() < until;) {
            scroll(el, el.scrollLeft, (top += step));
            await drawn();
          }
        }
        // One at a time, because a frame draws its own parts only while it's in view too.
        for (const [index, frame] of visible.entries()) {
          frame.scrollIntoView({ block: "center", behavior: "instant" });
          frames.set(frame, await captureFrame(frame, `${prefix}${index}-`));
        }
      }
    } finally {
      for (const [el, [left, top]] of places) scroll(el, left, top);
    }
    if (root) await Promise.all(visible.map(async (frame, index) => { frames.set(frame, await captureFrame(frame, `${prefix}${index}-`)); }));
    else await drawn();
    // What just came into view may still be fading or sliding in.
    const moving = (document.getAnimations?.() || []).filter((animation) => animation.playState === "running"
      && animation.timeline === document.timeline && Number.isFinite(Number(animation.effect?.getComputedTiming().endTime)));
    await atMost(3_000, Promise.all(moving.map((animation) => animation.finished.catch(() => null))));

    const images = Array.from(page.querySelectorAll("img"));
    // The viewer sends a page the user's uploads after it loads (withMediaBridge), and may refuse one.
    const unsent = () => images.filter((image) => image.hasAttribute("data-pg-src") && !image.src);
    for (const until = Date.now() + 5_000; unsent().length && Date.now() < until;) await atMost(50, new Promise(() => {}));
    // Pictures below the fold may not have loaded yet.
    for (const image of images) if (image.loading === "lazy") image.loading = "eager";
    await atMost(10_000, Promise.all([document.fonts?.ready, ...images.map((image) => image.decode?.().catch(() => null))]));

    // Nothing below awaits until the page is put back, so none of it is ever painted.
    const restore: [HTMLElement, string | null][] = [];
    const probe = document.createElement("span");
    probe.style.cssText = "all:initial";
    // In a box of its own, so a flex or grid page can't change what it reports.
    const holder = document.createElement("div");
    holder.style.cssText = "all:initial;display:block;position:absolute";
    holder.append(probe);

    // The window, not the box, cuts off and scrolls what this element's overflow says; the picture shows it all.
    const windowOverflow = root ? null
      : getComputedStyle(page).overflowY === "visible" ? document.body : page;

    const setHeight = (el: HTMLElement, height: number) => {
      const style = getComputedStyle(el);
      const inner = style.boxSizing === "border-box"
        ? height + px(style.borderTopWidth) + px(style.borderBottomWidth)
        : height - px(style.paddingTop) - px(style.paddingBottom);
      const across = style.width;
      restore.push([el, el.getAttribute("style")]);
      // A box with fixed proportions would get wider too.
      if (style.aspectRatio !== "auto") {
        el.style.setProperty("width", across, "important");
        el.style.setProperty("aspect-ratio", "auto", "important");
      }
      el.style.setProperty("transition", "none", "important");
      el.style.setProperty("max-height", "none", "important");
      el.style.setProperty("min-height", `${inner}px`, "important");
    };
    /** Make an element tall enough to show everything, and everything around it with it. */
    const grow = (el: HTMLElement, height: number) => {
      const around: [HTMLElement, number][] = [];
      for (let up = el.parentElement; up && up !== document.documentElement; up = up.parentElement) around.push([up, overflowing(up)]);
      setHeight(el, height);
      for (const [up, before] of around) {
        const extra = overflowing(up) - before;
        if (extra > 1 && getComputedStyle(up).display !== "inline") setHeight(up, up.clientHeight + extra);
      }
    };

    const css: string[] = [];
    const resources = new Map<string, string>();
    const token = (url: string) => {
      let name = resources.get(url);
      if (!name) resources.set(url, (name = `capture-file-${prefix}${resources.size}-end`));
      return name;
    };
    const wanted = new Set<string>();
    const families = new Set<string>();
    /** Point local references at the copy's ids and stand tokens in for files. */
    const links = (value: string) => (value.includes("url(") ? value.replace(/url\((["']?)(.*?)\1\)/g, (_all, _quote, url: string) => {
      if (url.startsWith("data:")) return `url("${url}")`;
      const hash = url.indexOf("#");
      if (hash === 0 || (hash > 0 && url.slice(0, hash) === document.baseURI.split("#")[0])) {
        wanted.add(url.slice(hash + 1));
        return `url("#${prefix}${url.slice(hash + 1)}")`;
      }
      return `url("${token(new URL(url, document.baseURI).href)}")`;
    }) : value);

    let html = "";
    let width: number;
    let height = 0;
    try {
      (root || document.body).append(holder);
      if (!root) {
        for (const [frame, copy] of frames) {
          if (copy && copy.height > frame.clientHeight + 1) grow(frame as HTMLElement, copy.height);
        }
        for (const el of [document.body, ...Array.from(document.body.querySelectorAll<HTMLElement>("*"))]) {
          if (el !== windowOverflow && isPanel(el)) grow(el, el.scrollHeight);
        }
      }
      const body = document.body;
      width = Math.ceil(root ? root.offsetWidth : Math.max(page.clientWidth, page.scrollWidth, body.scrollWidth));
      height = Math.ceil(root ? root.scrollHeight : Math.max(page.scrollHeight, body.scrollHeight));

      const initial = getComputedStyle(probe);
      const names = Array.from(initial).filter((name) => !name.startsWith("--")
        && !/(^|-)(inline|block)(-|$)/.test(name)
        && !/^(transition|animation|scroll|overscroll|view-|timeline|container|contain|content-visibility|will-change|cursor|pointer-events|user-|-webkit-user|touch-action|caret|aspect-ratio|interactivity|page$|speak|-webkit-locale|-webkit-tap|(x|y|r|d|cx|cy|rx|ry|zoom)$)/.test(name));
      const defaults = names.map((name) => initial.getPropertyValue(name));
      const styleText = (style: CSSStyleDeclaration) => {
        let text = "";
        names.forEach((name, index) => {
          let value = style.getPropertyValue(name);
          // Chrome blurs the wrong place behind an element inside a picture, so that effect is left out.
          if (!value || name.endsWith("backdrop-filter")) return;
          if (name === "transform-origin") {
            if (style.transform === "none" && style.rotate === "none" && style.scale === "none") return;
          } else if (name === "perspective-origin") {
            if (style.perspective === "none") return;
          } else if (value === defaults[index]) {
            // These defaults read differently from what they do: a line is medium, not 0, once it has a style;
            // its color follows the text; a flex item's smallest size is its content, not 0; and Safari gives
            // the page's own font as the default one.
            const line = /^(border-.*|outline|column-rule)-width$/.test(name) && style.getPropertyValue(name.replace("width", "style")) !== "none";
            const follows = /color$/.test(name) && name !== "color" && name !== "background-color" && value !== style.color;
            if (!line && !follows && !/^(min-|font-family$)/.test(name)) return;
          }
          if (/^overflow-/.test(name) && /auto|scroll/.test(value)) value = "hidden";
          text += `${name}:${links(value)};`;
        });
        for (const family of style.fontFamily.split(",")) families.add(family.trim().replace(/^["']|["']$/g, "").toLowerCase());
        // Browsers report a clamped box as something else, and then it isn't clamped.
        const clamp = style.getPropertyValue("-webkit-line-clamp");
        if (clamp && clamp !== "none") text += "display:-webkit-box;-webkit-box-orient:vertical;";
        return text;
      };

      const classes = new Map<string, string>();
      const classFor = (el: Element, style: CSSStyleDeclaration, extra: string) => {
        const own = styleText(style) + extra;
        const pseudos = ["::before", "::after"].map((pseudo) => {
          const drawn = getComputedStyle(el, pseudo);
          return drawn.content && drawn.content !== "none" && drawn.content !== "normal" ? `all:initial;${styleText(drawn)}` : "";
        });
        if ((el as HTMLInputElement).placeholder && !(el as HTMLInputElement).value) {
          const hint = getComputedStyle(el, "::placeholder");
          pseudos.push(`color:${hint.color};opacity:${hint.opacity}`);
        }
        const key = [own, ...pseudos].join("\n");
        let name = classes.get(key);
        if (!name) {
          classes.set(key, (name = `${prefix}c${classes.size}`));
          css.push(`.${name}{${own}}`);
          pseudos.forEach((text, index) => { if (text) css.push(`.${name}${["::before", "::after", "::placeholder"][index]}{${text}}`); });
        }
        return `capture ${name}`;
      };

      const out = document.implementation.createHTMLDocument("");
      const text = (value: string) => out.createTextNode(value.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, ""));

      const drawing = ["fill", "fill-opacity", "fill-rule", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-dashoffset",
        "stroke-linecap", "stroke-linejoin", "stroke-miterlimit", "opacity", "color", "display", "visibility", "transform", "transform-origin",
        "transform-box", "clip-path", "clip-rule", "mask", "filter", "stop-color", "stop-opacity", "vector-effect", "paint-order", "mix-blend-mode",
        "font-family", "font-size", "font-weight", "font-style", "letter-spacing", "text-anchor", "dominant-baseline", "marker-start", "marker-mid", "marker-end"];
      const copyDrawing = (el: Element, top: boolean): Element | null => {
        if (/^(style|script|title|desc|metadata)$/.test(el.localName)) return null;
        const copy = out.createElementNS(SVG, el.localName);
        for (const attr of Array.from(el.attributes)) {
          const name = attr.localName;
          if (/^(on|data-|aria-)/.test(name) || name === "class" || name === "style" || attr.name.startsWith("xmlns") || !/^[A-Za-z_][\w.-]*$/.test(name)) continue;
          if (name === "id") copy.setAttribute("id", prefix + attr.value);
          else if (name === "href") {
            if (attr.value.startsWith("#")) {
              wanted.add(attr.value.slice(1));
              copy.setAttribute("href", `#${prefix}${attr.value.slice(1)}`);
            } else if (el.localName === "image") copy.setAttribute("href", token(new URL(attr.value, document.baseURI).href));
          } else copy.setAttribute(name, links(attr.value));
        }
        if (!top) {
          const style = getComputedStyle(el);
          // Left to inherit where it does, so a symbol still takes its color from where it's used.
          const around = el.parentElement ? getComputedStyle(el.parentElement) : null;
          copy.setAttribute("style", drawing.map((name) => [name, style.getPropertyValue(name)])
            .filter(([name, value]) => value && !(/^(fill|stroke|color|visibility|font|letter|text|dominant|marker|paint|clip-rule)/.test(name)
              && value === around?.getPropertyValue(name) && !el.hasAttribute(name)))
            .map(([name, value]) => `${name}:${links(value)}`).join(";"));
          for (const family of style.fontFamily.split(",")) families.add(family.trim().replace(/^["']|["']$/g, "").toLowerCase());
        }
        for (const child of Array.from(el.childNodes)) {
          if (child.nodeType === 3) copy.append(text(child.nodeValue || ""));
          else if (child instanceof HTMLElement) copyInto(child, copy);
          else if (child instanceof Element) {
            const drawn = copyDrawing(child, false);
            if (drawn) copy.append(drawn);
          }
        }
        return copy;
      };

      const picture = (src: string | null) => {
        const image = out.createElement("img");
        // Drawn along with the page, instead of some time after it.
        image.setAttribute("decoding", "sync");
        if (src) image.setAttribute("src", src);
        return image;
      };
      /** What a canvas or video shows right now; null when the page may not read it. */
      const pixels = (el: HTMLCanvasElement | HTMLVideoElement) => {
        try {
          if (el instanceof HTMLCanvasElement) return el.toDataURL();
          if (!el.videoWidth || el.readyState < 2) return null;
          const canvas = document.createElement("canvas");
          canvas.width = el.videoWidth;
          canvas.height = el.videoHeight;
          canvas.getContext("2d")!.drawImage(el, 0, 0);
          return canvas.toDataURL();
        } catch {
          return null;
        }
      };

      const copyElement = (el: Element, style: CSSStyleDeclaration, shift: string): Element | null => {
        const tag = el.localName;
        let copy: Element;
        let extra = shift;
        let children = true;
        if (el instanceof SVGElement) {
          copy = copyDrawing(el, true)!;
          children = false;
        } else if (el instanceof HTMLImageElement) {
          const src = el.currentSrc || el.src;
          // A very narrow drawing can round to 0 one way.
          const loaded = el.naturalWidth > 0 || el.naturalHeight > 0;
          copy = picture(src && loaded ? token(src) : null);
          if (!loaded && (src || el.hasAttribute("data-pg-src"))) missing++;
        } else if (el instanceof HTMLVideoElement || el instanceof HTMLCanvasElement) {
          const poster = el instanceof HTMLVideoElement && el.poster ? token(el.poster) : null;
          const shown = pixels(el) || poster;
          if (!shown) missing++;
          copy = picture(shown);
          children = false;
        } else if (tag === "iframe") {
          const inner = frames.get(el);
          copy = out.createElement("div");
          extra += "overflow:hidden;";
          if (style.display === "inline") extra += "display:inline-block;";
          if (inner) {
            copy.innerHTML = inner.html;
            css.push(inner.css);
          } else {
            missing++;
            extra += "background:#64748b;";
          }
          children = false;
        } else {
          copy = out.createElement(/^(html|body|object|embed|audio)$/.test(tag) || !/^[a-z][a-z0-9-]*$/.test(tag) ? "div" : tag);
          for (const name of ["type", "value", "max", "min", "open", "start", "reversed", "colspan", "rowspan", "span", "dir", "lang", "placeholder", "disabled", "rows", "cols", "size", "multiple", "label"]) {
            const value = el.getAttribute(name);
            if (value !== null) copy.setAttribute(name, value);
          }
          if (el instanceof HTMLInputElement) {
            const hidden = el.type === "password" || el.hasAttribute("data-secret-field");
            if (hidden) copy.setAttribute("value", "•".repeat(el.value.length));
            else if (el.type !== "file") copy.setAttribute("value", el.value);
            if (hidden) copy.setAttribute("type", "text");
            if (el.checked) copy.setAttribute("checked", "");
          } else if (el instanceof HTMLOptionElement && el.selected) copy.setAttribute("selected", "");
          else if (el instanceof HTMLTextAreaElement) {
            copy.append(text(el.value));
            children = false;
          }
        }
        if (el === windowOverflow) extra += "overflow:visible;";
        if (style.position === "fixed" && !root) {
          // Pinned to the window: a bar at the bottom belongs at the end of the page, a backdrop covers it all.
          const box = el.getBoundingClientRect();
          if (box.height >= innerHeight * 0.95) extra += `top:0;bottom:auto;height:${height}px;max-height:none;`;
          else if (innerHeight - box.bottom < box.top) extra += `top:auto;bottom:${style.bottom};`;
        }
        copy.setAttribute("class", classFor(el, style, extra));
        if (children) copyChildren(el, copy);
        return copy;
      };
      const copyInto = (el: Element, to: Element, shift = "") => {
        if (el === holder || /^(script|style|link|meta|head|template|noscript|source|track|param|title)$/.test(el.localName)) return;
        const style = getComputedStyle(el);
        if (style.display === "none") return;
        if (style.display === "contents" && el.localName === "slot") return copyChildren(el, to);
        const copy = copyElement(el, style, shift);
        if (copy) to.append(copy);
      };
      const copyChildren = (el: Element, to: Element) => {
        const assigned = el instanceof HTMLSlotElement ? el.assignedNodes() : [];
        const nodes = assigned.length ? assigned : Array.from((el.shadowRoot || el).childNodes);
        const page = el === document.documentElement || el === document.body;
        const shift = !page && (el.scrollTop || el.scrollLeft) ? `translate:${-el.scrollLeft}px ${-el.scrollTop}px;` : "";
        for (const node of nodes) {
          if (node.nodeType === 3) to.append(text(node.nodeValue || ""));
          else if (node instanceof Element) copyInto(node, to, shift);
        }
      };

      const sheet = out.createElement("div");
      copyInto(page, sheet);
      // Drawings may use gradients or symbols from a part of the page that isn't shown.
      const defs = out.createElementNS(SVG, "svg");
      defs.setAttribute("style", "position:absolute;width:0;height:0");
      sheet.append(defs);
      for (const name of wanted) {
        if (Array.from(sheet.querySelectorAll("[id]")).some((el) => el.id === prefix + name)) continue;
        const from = document.getElementById(name);
        const drawn = from instanceof SVGElement ? copyDrawing(from as Element, false) : null;
        if (drawn) defs.append(drawn);
      }
      // The page's background fills the whole picture, as it fills the window.
      const painted = [page, document.body].map((el) => getComputedStyle(el))
        .find((style) => style.backgroundImage !== "none" || !/^(transparent|rgba\(0, 0, 0, 0\))$/.test(style.backgroundColor));
      const background = !root && painted
        ? ["color", "image", "size", "position", "repeat", "origin", "clip"].map((name) => `background-${name}:${links(painted.getPropertyValue(`background-${name}`))}`).join(";")
        : "";
      css.push(`.${prefix}page{position:relative;transform:translate(0);overflow:hidden;width:${width}px;height:${height}px;${background}}`);
      sheet.setAttribute("class", `${prefix}page`);
      html = new XMLSerializer().serializeToString(sheet);
    } finally {
      holder.remove();
      for (const [el, style] of restore.reverse()) {
        if (style === null) el.removeAttribute("style");
        else el.setAttribute("style", style);
      }
    }

    // Fonts: only faces the copy uses and the page has loaded.
    const fonts: string[] = [];
    const weight = (value: string) => value.replace("normal", "400").replace("bold", "700") || "400";
    const loaded = new Set(Array.from(document.fonts || []).filter((face) => face.status === "loaded")
      .map((face) => [face.family.replace(/["']/g, "").toLowerCase(), weight(face.weight), face.style, face.unicodeRange.toUpperCase()].join("|")));
    const readRules = async (rules: CSSRuleList, base: string): Promise<void> => {
      for (const rule of Array.from(rules)) {
        const nested = (rule as CSSGroupingRule).cssRules;
        const imported = (rule as CSSImportRule).styleSheet;
        if (rule instanceof CSSFontFaceRule) {
          const get = (name: string) => rule.style.getPropertyValue(name).trim();
          const family = get("font-family").replace(/["']/g, "");
          const range = get("unicode-range");
          if (!families.has(family.toLowerCase())
            || !loaded.has([family.toLowerCase(), weight(get("font-weight")), get("font-style") || "normal", (range || "U+0-10FFFF").toUpperCase()].join("|"))) continue;
          const url = /url\((["']?)(.*?)\1\)/.exec(get("src"))?.[2];
          const data = url ? await readFile(new URL(url, base).href) : null;
          if (!data) { if (url) missing++; continue; }
          fonts.push(`@font-face{font-family:"${family}";font-weight:${get("font-weight") || "normal"};font-style:${get("font-style") || "normal"};`
            + `${range ? `unicode-range:${range};` : ""}src:url("${data}")}`);
        } else if (imported) await readSheet(imported);
        else if (nested && !(rule instanceof CSSStyleRule)) await readRules(nested, base);
      }
    };
    const readSheet = async (from: CSSStyleSheet) => {
      let rules: CSSRuleList | null = null;
      try {
        rules = from.cssRules;
      } catch {
        // Another site's stylesheet: only its text can be asked for.
        try {
          const readable = new CSSStyleSheet();
          readable.replaceSync(await (await fetch(from.href!)).text());
          rules = readable.cssRules;
        } catch { /* its fonts fall back */ }
      }
      if (rules) await readRules(rules, from.href || document.baseURI);
    };
    if (loaded.size) for (const from of Array.from(document.styleSheets)) await readSheet(from);

    const pending: PageSnapshot["pending"] = [];
    let styles = css.join("\n");
    await Promise.all(Array.from(resources, async ([url, name]) => {
      const data = await readFile(url);
      if (!data) pending.push({ token: name, url });
      else {
        html = html.split(name).join(data);
        styles = styles.split(name).join(data);
      }
    }));
    for (const inner of frames.values()) {
      if (!inner) continue;
      fonts.push(...inner.fonts);
      pending.push(...inner.pending);
      missing += inner.missing;
    }
    return { html, css: styles, fonts, width, height, pending, missing };
  };

  try {
    const snapshot = await copyPage();
    reply({ snapshot });
    return snapshot;
  } catch (error) {
    reply({ error: String(error) });
    if (id) return null;
    throw error;
  }
}
