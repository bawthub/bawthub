/**
 * TASK-3096: the phone's Back button closes what's open on top (an image
 * viewer, for now) before the app goes back a page.
 *
 * The app shell calls `window.__bawthubBack()` on Back. It returns true when
 * the page handled it (the newest registered overlay closed); otherwise the
 * shell goes back in the web view's history, and at its start sends the app
 * to the background. Outside the app nothing calls it.
 */

type BackHandler = () => void;

const handlers: BackHandler[] = [];

function install(): void {
  if (typeof window === "undefined") return;
  (window as unknown as { __bawthubBack?: () => boolean }).__bawthubBack = handleBackButton;
}

/** While registered, Back calls [close] instead of leaving the page. Returns the unregister. */
export function onBackButton(close: BackHandler): () => void {
  install();
  const entry: BackHandler = () => close();
  handlers.push(entry);
  return () => {
    const i = handlers.lastIndexOf(entry);
    if (i >= 0) handlers.splice(i, 1);
  };
}

/** What the shell's Back calls: true when an overlay took it. */
export function handleBackButton(): boolean {
  const top = handlers[handlers.length - 1];
  if (!top) return false;
  top();
  return true;
}
