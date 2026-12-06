import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { eventLaneInsets } from "./notificationPlacement";

const host = readFileSync(new URL("./NotificationHost.tsx", import.meta.url), "utf8");
const css = readFileSync(new URL("../globals.css", import.meta.url), "utf8");

test("live ticker uses the measured top menu at every breakpoint", () => {
  assert.match(host, /fixed inset-x-0 \$\{below && !open \? "top-\[calc\(var\(--event-row-top,var\(--app-nav-height,56px\)\)\+var\(--ops-strip-offset,0px\)\)\]" : open \? "top-0" : /);
  // Without a menu bar (Home) the resting ticker starts below the ops strip;
  // with a bar the calc resolves to 0.
  assert.match(host, /"top-\[calc\(var\(--app-nav-height,var\(--ops-strip-offset,0px\)\)-var\(--app-nav-height,0px\)\)\]"/);
  assert.match(host, /h-\[var\(--app-nav-height,56px\)\] items-center/);
  assert.doesNotMatch(host, /sm:(?:bottom-|top-auto|right-|inset-x-auto|flex-col)/);
  assert.match(host, /max-w-\[26rem\]/);
});

test("ticker shows every live notice and folds only measured overflow", () => {
  const ticker = readFileSync(new URL("./NotificationTicker.tsx", import.meta.url), "utf8");
  assert.match(host, /<NotificationTicker notifications=\{notifications\}/);
  assert.doesNotMatch(host, /notifications\.slice\(-1\)/);
  assert.match(ticker, /foldedTickerCount\(/);
  assert.match(ticker, /justify-center gap-3/);
  assert.match(ticker, /foldedCount=\{index === 0 \? hidden : 0\}/);
  assert.doesNotMatch(ticker, /data-ticker-overflow|chipWidth|mobileOverflow|sm:hidden|max-sm:hidden|max-w-\[26rem\]/);
  const toast = readFileSync(new URL("./NotificationToast.tsx", import.meta.url), "utf8");
  // No side gutters: the count rides the sender avatar and the X sits on the
  // pill's own corner, so several pills cluster as one centred group.
  assert.doesNotMatch(toast, /pl-10|self-center pr-8/);
  assert.match(toast, /senderAdornment=\{senderBadge \? <SenderCountBadge count=\{foldedCount\} \/> : undefined\}/);
  assert.match(toast, /Open event log: \$\{foldedCount\} earlier live events/);
});

test("rail clearance is symmetric so the centred group sits on the true centre", () => {
  assert.match(host, /const edge = Math\.max\(insets\.left, insets\.right\)/);
  assert.match(host, /"--event-left-inset": `\$\{lane\.left\}px`, "--event-right-inset": `\$\{lane\.right\}px`/);
});

test("the overlay row gives way to the top-right controls (bell, avatar)", () => {
  const nav = readFileSync(new URL("../AppMainNav.tsx", import.meta.url), "utf8");
  assert.equal(nav.match(/data-app-header-controls=""/g)?.length, 2);
  assert.match(host, /const lane = eventLaneInsets\(viewportWidth, edge, below \|\| open \? null : headerLeft\)/);
  // Wide: still centred, clear of a 140px control group.
  assert.deepEqual(eventLaneInsets(1440, 40, 1300), { left: 148, right: 148, fits: true });
  // Phone: lane keeps its left edge and stops short of the bell.
  assert.deepEqual(eventLaneInsets(390, 8, 245), { left: 8, right: 153, fits: true });
  // Collapsed panel: only the 40px handle remains.
  assert.deepEqual(eventLaneInsets(390, 8, 350), { left: 8, right: 48, fits: true });
  // Not sharing the bar (below placement, event log, no controls).
  assert.deepEqual(eventLaneInsets(390, 8, null), { left: 8, right: 8, fits: true });
  assert.deepEqual(eventLaneInsets(390, 8, 2000), { left: 8, right: 8, fits: true });
});

test("the overlay row keeps to the bar's free space and never covers a menu link", () => {
  const nav = readFileSync(new URL("../AppMainNav.tsx", import.meta.url), "utf8");
  // Both the desktop and the phone link rows are measured.
  assert.equal(nav.match(/data-app-nav-links=""/g)?.length, 2);
  // Desktop, short menu: the centred lane already clears the links.
  assert.deepEqual(eventLaneInsets(1440, 40, 1300, 300), { left: 308, right: 308, fits: true });
  // Desktop, long menu: the lane runs from the last link to the controls.
  assert.deepEqual(eventLaneInsets(1440, 40, 1295, 1010), { left: 1018, right: 153, fits: true });
  // No room for one pill (phone menu runs under the controls): leave the bar.
  assert.equal(eventLaneInsets(390, 8, 245, 400).fits, false);
  assert.equal(eventLaneInsets(1440, 40, 1295, 1100).fits, false);
  // Hidden menu (slid off-screen) is ignored.
  assert.deepEqual(eventLaneInsets(390, 8, 350, null), { left: 8, right: 48, fits: true });
});

test("overlay pills stay on the bar; hovering the menu drops them below it, still reachable", () => {
  // Only the explicit below-bar preference leaves the bar, so a crowded bar
  // never pushes chat content down.
  assert.match(host, /const below = placement === "below";/);
  assert.match(host, /z-\[9995\] \$\{open \|\| below \? "" : "\[transition:top_0s_linear_600ms\] \[html:has\(\[data-app-primary-nav\]:hover\)_&\]:top-\[var\(--app-nav-height,56px\)\] hover:top-\[var\(--app-nav-height,56px\)\] /);
  // TASK-2846: the return waits so the pointer can cross the gap onto a pill;
  // the drop itself (either hover state) has no delay.
  assert.match(host, /\[html:has\(\[data-app-primary-nav\]:hover\)_&\]:\[transition-delay:0s\] hover:\[transition-delay:0s\]"\} /);
  assert.doesNotMatch(host, /primary-nav\]:hover\)_&\]:invisible/);
  assert.match(host, /chromeBottom != null \? \{ "--event-row-top": `\$\{chromeBottom\}px` \}/);
});

test("event log opens below the navigation and retains rail clearance", () => {
  assert.match(host, /pt-\[calc\(var\(--app-nav-height,56px\)\+0\.5rem\)\]/);
  assert.match(host, /--event-left-inset/);
  assert.match(host, /--event-right-inset/);
  assert.match(host, /calculateDrawerInsets/);
});

test("relay avatars share the homepage's embossed dark bubble", () => {
  const relay = readFileSync(new URL("./InterBotRelay.tsx", import.meta.url), "utf8");
  assert.match(relay, /<BotChip[^>]*avatarVariant="rail"/);
});

test("phone live relays keep the original geometry rather than borrowing compact history sizes", () => {
  const relay = readFileSync(new URL("./InterBotRelay.tsx", import.meta.url), "utf8");
  assert.match(relay, /size=\{compact \? "sm" : "md"\}/);
  assert.match(relay, /connectorSize = compact \? "h-4 w-4" : "h-6 w-6"/);
  assert.doesNotMatch(relay, /useNarrow|matchMedia|data-narrow|compact \|\| narrow/);
  assert.match(css, /\.relay \{\s*gap: 0\.5rem;\s*\}/);
  assert.doesNotMatch(css, /\.relay\[data-narrow\]/);
  // The smaller adjacent activity avatar was already present in the original;
  // restoring the relay must not enlarge it or the shared avatar size table.
  const drawer = readFileSync(new URL("../chat/ReasoningTopDrawer.tsx", import.meta.url), "utf8");
  assert.match(drawer, /<BotAvatar[\s\S]*?size="sm"[\s\S]*?variant="rail"/);
});

test("relay dismissal reveals on hover/focus only where hover exists", () => {
  assert.match(css, /\.relay-dismiss \{ opacity: 1;[^}]*\}/);
  const hoverOnly = css.match(/@media \(hover: hover\) \{([^}]+\})/)?.[1];
  assert.ok(hoverOnly, "hide rule is scoped to hover-capable pointers");
  assert.match(hoverOnly, /\.relay-toast:not\(:hover\):not\(:focus-within\) \.relay-dismiss \{ opacity: 0; \}/);
  // Outside that media query the control must stay visible (touch has no hover).
  const unscoped = css.replace(/@media \(hover: hover\) \{[^}]+\}\s*\}/g, "");
  assert.doesNotMatch(unscoped, /\.relay-dismiss\s*\{[^}]*opacity:\s*0/);
});

test("relay foreground remains opaque; shared glass sits behind motion as a sibling", () => {
  assert.match(css, /\.relay-toast\.event-toast-enter \{ animation: none; \}/);
  const floating = css.match(/\.floating-glass-surface\.relay-floating \{([^}]+)\}/)?.[1];
  assert.ok(floating);
  assert.match(floating, /background: none;/);
  assert.match(floating, /backdrop-filter: none;/);
  const relay = readFileSync(new URL("./InterBotRelay.tsx", import.meta.url), "utf8");
  assert.match(relay, /aria-hidden="true" className="floating-glass-surface relay-glass-fill"/);
  const fill = css.match(/\.relay-glass-fill \{([^}]+)\}/)?.[1];
  assert.ok(fill);
  assert.doesNotMatch(fill, /(?:background|backdrop-filter):/, "fill inherits the unchanged shared cool glass");
  assert.match(fill, /z-index: -1/);
  assert.match(css, /\.floating-glass-surface\.relay-floating::before\s*\{[^}]*background: conic-gradient/);
  assert.doesNotMatch(css, /\.relay-arrows > \*\s*\{[^}]*opacity:/);
  for (const name of ["relay-flow", "relay-sweep"]) {
    const frames = css.match(new RegExp(`@keyframes ${name} \\{([\\s\\S]*?)\\n\\}`))?.[1];
    assert.ok(frames, `${name} exists`);
    assert.doesNotMatch(frames, /opacity/);
    assert.match(frames, /transform:/);
  }
});

test("phone-width PopupShell keeps its header clear while notices stay visible", () => {
  const shell = readFileSync(new URL("../../lib/ui/PopupShell.tsx", import.meta.url), "utf8");
  assert.match(shell, /POPUP_OPEN_ATTRIBUTE = "data-popup-shell-open"/);
  assert.match(shell, /setAttribute\(POPUP_OPEN_ATTRIBUTE, ""\)/);
  assert.match(shell, /if \(--openPopups === 0\) \{[^}]*removeAttribute\(POPUP_OPEN_ATTRIBUTE\)/);
  // TASK-2311: on phones the host stays above every shell (a toast under a
  // full-screen shell is invisible) and docks to the bottom so the shell's
  // header/close at the top stays usable. TASK-2735: from sm up, popups win;
  // the host drops under the PopupShell layer so relay pills never cover one.
  assert.match(host, /z-\[9995\] \$\{open \|\| below \? "" : "[^"]*"\} sm:\[html\[data-popup-shell-open\]_&\]:z-\[900\] max-sm:\[html\[data-popup-shell-open\]_&\]:top-auto max-sm:\[html\[data-popup-shell-open\]_&\]:bottom-\[env\(safe-area-inset-bottom,0px\)\] /);
  assert.doesNotMatch(host, /max-sm:\[html\[data-popup-shell-open\]_&\]:z-/);
  // The docked ticker sizes to its toast: a two-line pill is taller than the
  // nav-height host and would be clipped below the viewport edge.
  assert.match(host, /h-\[var\(--app-nav-height,56px\)\] items-center max-sm:\[html\[data-popup-shell-open\]_&\]:h-auto max-sm:\[html\[data-popup-shell-open\]_&\]:pb-2"/);
});

test("below-bar placement is opt-in and publishes its height for reasoning", () => {
  assert.match(host, /prefs\.get\(NOTIFICATION_PLACEMENT_PREF, "overlay"\)/);
  assert.match(host, /root\.style\.setProperty\(EVENT_ROW_OFFSET_VAR/);
  assert.match(host, /root\.style\.removeProperty\(EVENT_ROW_OFFSET_VAR\)/);
  const drawer = readFileSync(new URL("../chat/ReasoningTopDrawer.tsx", import.meta.url), "utf8");
  assert.equal((drawer.match(/var\(--event-row-offset, 0px\)/g) ?? []).length, 2);
});
