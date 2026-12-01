const dismissing = new WeakSet<HTMLElement>();

/** The startup fade is cosmetic: animation events must never gate input. */
export function dismissStartupSplash(): void {
  const splash = document.getElementById("app-splash");
  if (!splash || dismissing.has(splash)) return;
  dismissing.add(splash);

  // Release hit-testing before starting the fade, including when the browser
  // skips the transition (first paint, background tabs, or disabled motion).
  splash.style.pointerEvents = "none";
  splash.setAttribute("aria-hidden", "true");

  const finish = () => {
    splash.style.display = "none";
    window.clearTimeout(fallback);
    splash.removeEventListener("transitionend", onTransitionFinished);
    splash.removeEventListener("transitioncancel", onTransitionFinished);
  };
  const onTransitionFinished = (event: TransitionEvent) => {
    if (event.target === splash && event.propertyName === "opacity") finish();
  };
  // index.html uses a 350ms opacity fade. There may be no transition/event at
  // all, so this deadline is cleanup, not a prerequisite for using the app.
  const fallback = window.setTimeout(finish, 400);
  splash.addEventListener("transitionend", onTransitionFinished);
  splash.addEventListener("transitioncancel", onTransitionFinished);
  splash.style.opacity = "0";
}
