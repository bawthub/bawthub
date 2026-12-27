"use client";

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { botStripNeighbour, useBotStrip, useBotStripRoom } from "./(app)/botStrip";
import { onAppEvent } from "@/lib/appEvents";
import { readVisibleViewport } from "@/lib/ui/visibleViewport";

type ShellMetricsInput = {
  /** The nav capsule; its owner also attaches the wheel and motion listeners. */
  primaryNavRef: RefObject<HTMLDivElement | null>;
  phoneNav: boolean;
  activeSectionId: string | undefined;
  rightHidden: boolean;
  /** The page shows the right panel at all. */
  hasRightPanel: boolean;
};

/**
 * Measures the top bar and the right panel, and publishes the sizes the rest of
 * the app lays out against (--app-nav-height, --app-bot-rail-width and friends).
 */
export function useShellMetrics({ primaryNavRef, phoneNav, activeSectionId, rightHidden, hasRightPanel }: ShellMetricsInput) {
  // Measured panel widths drive the collapse slide via animated `left` /
  // `right` instead of `transform`. We avoid `transform` on these wrappers
  // because any transform on a backdrop-filter ancestor kills the filter
  // for every glass element inside (primary/secondary nav, notification
  // capsule, bot rail). Measuring lets us slide the panel by its own
  // rendered width even though percentage positioning resolves against the viewport
  // (not the element) the way `translateX(100%)` does.
  const [leftPanelWidth, setLeftPanelWidth] = useState(0);
  const [rightPanelWidth, setRightPanelWidth] = useState(0);
  const leftPanelRef = useRef<HTMLDivElement>(null);
  const topBarRef = useRef<HTMLDivElement>(null);
  const rightPanelRef = useRef<HTMLDivElement>(null);
  const rightExpandHandleRef = useRef<HTMLButtonElement>(null);
  // Phone: the right controls (open panel, or the Show controls tab with its
  // approval chip) float over the bar's right end. Measure how far they cover
  // the bar so its trailing padding lets the last slot scroll fully clear.
  useLayoutEffect(() => {
    const nav = primaryNavRef.current;
    if (!phoneNav || !nav) return;
    const update = () => {
      const navRect = nav.getBoundingClientRect();
      let coverLeft = navRect.right;
      for (const el of [rightPanelRef.current, rightExpandHandleRef.current]) {
        if (!el) continue;
        const r = el.getBoundingClientRect();
        // Only the part of the overlay that shares the bar's row matters.
        if (r.width > 0 && r.top < navRect.bottom && r.bottom > navRect.top && r.left < coverLeft) coverLeft = Math.max(r.left, navRect.left);
      }
      const clearance = Math.ceil(navRect.right - coverLeft) + 8;
      nav.style.setProperty("--phone-nav-trailing", `${Math.max(clearance, 40)}px`);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(nav);
    if (rightPanelRef.current) ro.observe(rightPanelRef.current);
    if (rightExpandHandleRef.current) ro.observe(rightExpandHandleRef.current);
    // The panel slides via `right` (no resize), so re-measure when it settles.
    const panel = rightPanelRef.current;
    panel?.addEventListener("transitionend", update);
    return () => { ro.disconnect(); panel?.removeEventListener("transitionend", update); };
  }, [primaryNavRef, phoneNav, rightHidden, activeSectionId]);
  // When the mobile keyboard opens, iOS shifts the visual viewport down
  // (visualViewport.offsetTop > 0) while leaving `position:fixed; top:0`
  // elements anchored to the layout viewport — so the bot bar scrolls above
  // the visible area and only its bottom edge shows. Track offsetTop and push
  // the right panel down by that amount so the bots stay reachable.
  const [rightPanelKeyboardTop, setRightPanelKeyboardTop] = useState(0);
  // When the keyboard is open, cap the right panel height to the visual
  // viewport so it can't extend behind the keyboard and overlap the composer.
  const [rightPanelMaxHeight, setRightPanelMaxHeight] = useState<number | null>(null);

  useLayoutEffect(() => {
    const panel = primaryNavRef.current;
    const bar = topBarRef.current;
    if (!panel || !bar) return;
    const setHeight = () => {
      // Preserve subpixel height so the sidebar outline meets the primary
      // border exactly, including browser zoom and fractional font sizing.
      // --app-top-bar-height is the bar itself (the header capsule matches it);
      // --app-nav-height adds the in-flow call row under it (TASK-3047) so
      // every page starts below both.
      // data-call-row: that row shows, so what is pinned under it joins on.
      const root = document.documentElement;
      const menu = panel.getBoundingClientRect().height;
      const both = bar.getBoundingClientRect().height;
      root.style.setProperty("--app-top-bar-height", `${menu}px`);
      root.style.setProperty("--app-nav-height", `${both}px`);
      root.toggleAttribute("data-call-row", both - menu > 1);
    };
    setHeight(); // synchronous initial measurement before first paint
    const ro = new ResizeObserver(setHeight);
    ro.observe(panel);
    ro.observe(bar);
    return () => {
      ro.disconnect();
      document.documentElement.style.removeProperty("--app-nav-height");
      document.documentElement.style.removeProperty("--app-top-bar-height");
      document.documentElement.removeAttribute("data-call-row");
    };
  }, [primaryNavRef]);

  // ── Measure LEFT panel width → drives non-transform collapse slide ──
  useLayoutEffect(() => {
    const panel = leftPanelRef.current;
    if (!panel) return;
    const measure = () => {
      setLeftPanelWidth(Math.round(panel.getBoundingClientRect().width));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(panel);
    return () => ro.disconnect();
  }, []);

  // TASK-3151: publish the rail's width app-wide so page overlays pinned to the
  // top-right (avatar toolbar) can keep their controls clear of it.
  // --app-bot-rail-width is the open rail, which runs down the page's side.
  // --app-bot-row-clear is what a row right under the top bar (second menu,
  // jobs, call, avatar toolbar) leaves free: the open rail or, minimized, the
  // strip. Beside a menu the strip's share is fixed, so no button moves as
  // bots start and stop (TASK-3882).
  const stripMinimized = useBotStrip((s) => s.minimized);
  const stripBesideMenu = useBotStrip((s) => botStripNeighbour(s) === "menu");
  const stripRoom = useBotStripRoom();
  useLayoutEffect(() => {
    const root = document.documentElement;
    const rail = rightHidden ? null : rightPanelRef.current?.querySelector<HTMLElement>("[data-app-bot-rail]");
    root.toggleAttribute("data-bot-strip", !!rail && stripMinimized);
    const clear = () => {
      root.removeAttribute("data-bot-strip");
      root.style.removeProperty("--app-bot-rail-width");
      root.style.removeProperty("--app-bot-row-clear");
    };
    if (!rail) { clear(); return; }
    const measure = () => {
      const width = `${Math.ceil(rail.getBoundingClientRect().width)}px`;
      root.style.setProperty("--app-bot-rail-width", stripMinimized ? "0px" : width);
      root.style.setProperty("--app-bot-row-clear", stripMinimized && stripBesideMenu ? `calc(${stripRoom}px + env(safe-area-inset-right, 0px))` : width);
    };
    measure();
    const ro = new ResizeObserver(measure);
    // Turning a phone changes only the rail's padding.
    ro.observe(rail, { box: "border-box" });
    return () => { ro.disconnect(); clear(); };
  }, [rightHidden, hasRightPanel, stripMinimized, stripBesideMenu, stripRoom]);

  // Keep enough room for the dominant right-hand rail. Measuring avoids a
  // hard-coded max-width adjustment as the controls change width.
  useLayoutEffect(() => {
    const panel = rightPanelRef.current;
    if (!panel) {
      setRightPanelWidth(0);
      return;
    }
    const measure = () => setRightPanelWidth(Math.round(panel.getBoundingClientRect().width));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(panel);
    return () => ro.disconnect();
  }, [hasRightPanel]);

  // ── SINGLE SOURCE OF TRUTH for the bot rail's keyboard-aware bounds. ──
  // This panel (and the FloatingBotList rail inside it) is global furniture
  // mounted on every route, so its keyboard handling MUST live here — not in
  // the chat module, which only mounts on /chat. Previously the rail height
  // cap was computed in BOTH this file and chat's useKeyboardInset.ts with the
  // same `innerHeight - vv.height - vv.offsetTop` formula; they drifted and the
  // rail kept overlapping the keyboard on non-chat pages (the "fixed 10 times"
  // regression). One owner now. The rail TRUNCATES via --app-bot-rail-max
  // rather than hiding; "squashed but visible" is the intended UX.
  //
  // iOS scrolls top:0 fixed elements out of view when the keyboard opens, so we
  // also pin `top` to visualViewport.offsetTop to ride the bar back down.
  useEffect(() => {
    const vv = typeof window !== "undefined" ? window.visualViewport : null;
    if (!vv) return;
    const KEYBOARD_THRESHOLD = 100;
    // Header capsule (search / bell / user) sits above the rail inside this panel.
    const RIGHT_PANEL_HEADER_PX = 50;
    const BOT_RAIL_CLEARANCE_PX = 16;
    const update = () => {
      const visible = readVisibleViewport()!;
      const visibleHeight = Math.round(visible.height);
      // Chat composer (bottom stack) — present only on /chat; 0 elsewhere.
      const stack = document.querySelector<HTMLElement>("[data-chat-bottom-stack='true']");
      const bottomStackHeight = stack ? Math.round(stack.getBoundingClientRect().height) : 0;

      // PRIMARY FIX — threshold-free. Bind the rail's scroll-strip cap DIRECTLY
      // to the live visualViewport height. visualViewport.height shrinks on its
      // own when the iOS keyboard opens, so the rail shrinks automatically and
      // grows back when it closes — with NO "is the keyboard open?" detection.
      // Every previous attempt gated this on `innerHeight - vv.height > 100`,
      // which never tripped on the target device, so the rail never shrank.
      // The CSS clamps this against the normal dvh cap, so the rail only ever
      // gets SMALLER than its usual size, never taller.
      const railMax = Math.max(
        96,
        visibleHeight - bottomStackHeight - RIGHT_PANEL_HEADER_PX - BOT_RAIL_CLEARANCE_PX,
      );
      // On the strip, not <html>: a root variable restyles the whole page, and
      // this runs whenever a bot starts or the composer grows (TASK-3863).
      const value = `${railMax}px`;
      for (const strip of document.querySelectorAll<HTMLElement>(".bot-rail-scroll")) {
        if (strip.style.getPropertyValue("--app-bot-rail-max") !== value) strip.style.setProperty("--app-bot-rail-max", value);
      }

      // Secondary: ride the fixed panel down with the viewport and hard-clip it
      // only when the keyboard is clearly open. Gated so overflow:hidden doesn't
      // clip avatar hover/quick-chat popovers in the normal (no-keyboard) state.
      const keyboardH = Math.max(0, visible.innerHeight - visible.height - visible.offsetTop);
      if (keyboardH > KEYBOARD_THRESHOLD) {
        setRightPanelKeyboardTop(Math.max(0, Math.round(visible.offsetTop)));
        setRightPanelMaxHeight(Math.max(120, visibleHeight - bottomStackHeight - BOT_RAIL_CLEARANCE_PX));
      } else {
        setRightPanelKeyboardTop(0);
        setRightPanelMaxHeight(null);
      }
    };
    update();
    vv.addEventListener("resize", update);
    vv.addEventListener("scroll", update);
    // TASK-2889: the composer stack grows and shrinks on its own (turn changes,
    // navigator bar, menus). Without browser-chrome resizes, as in device full
    // screen, nothing else would re-run this and a stale tall stack kept the
    // rail capped mid-screen.
    window.addEventListener("resize", update);
    const offUpdate = onAppEvent("app:bot-rail-bounds", update);
    return () => {
      vv.removeEventListener("resize", update);
      vv.removeEventListener("scroll", update);
      window.removeEventListener("resize", update);
      offUpdate();
    };
  }, []);

  return {
    topBarRef, leftPanelRef, rightPanelRef, rightExpandHandleRef,
    leftPanelWidth, rightPanelWidth, rightPanelKeyboardTop, rightPanelMaxHeight, stripMinimized,
  };
}
