/** Reference-counted across popups, diffs and the Playground viewer, including out-of-order closes. */
const locks = new Set<symbol>();
let original = "";
export function lockOverlayScroll(body: HTMLElement): () => void {
  if (!locks.size) { original = body.style.overflow; body.style.overflow = "hidden"; }
  const token = Symbol();
  locks.add(token);
  return () => {
    if (!locks.delete(token)) return;
    if (!locks.size) body.style.overflow = original;
  };
}
