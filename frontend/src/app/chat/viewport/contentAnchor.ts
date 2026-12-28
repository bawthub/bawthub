/** Reader-content anchors survive live → committed DOM replacement. A message
 * wrapper alone cannot hold text when reasoning/tools are inserted inside it. */
export interface ContentAnchor {
  key: string;
  block: number;
  offset: number;
  root: HTMLElement;
  prefix: string;
  text: string;
  /** Hold the root's own top, not a block in it (an opened or closed tool card). */
  whole?: boolean;
}
const BLOCKS = 'p, pre, li, h1, h2, h3, h4, h5, h6, table, blockquote';
function blocks(root: HTMLElement): HTMLElement[] {
  // A compact card's preview is temporary. Its pre/args nodes disappear on
  // completion; anchoring them would then resolve to a different root pixel.
  // Use the persistent header, not the whole card (whose body may be clipped
  // at the viewport top while the reader is looking at the answer below).
  if (root.dataset.toolExpanded === 'false') {
    const header = root.querySelector<HTMLElement>(':scope > [aria-expanded]');
    if (header) return [header];
  }
  // Do not anchor both a list/quote and its descendants; choose the leaves.
  // Nested tools own their anchors. An agent container must not capture a
  // child's transient preview or shadow that child's persistent header.
  const children = Array.from(root.querySelectorAll<HTMLElement>(BLOCKS))
    .filter(el => !el.querySelector(BLOCKS) && el.closest('[data-scroll-anchor]') === root);
  return children.length ? children : root.querySelector('[data-scroll-anchor]') ? [] : [root];
}
export function captureContentAnchor(container: HTMLElement, preferred?: HTMLElement): ContentAnchor | null {
  const top = container.getBoundingClientRect().top;
  const bottom = top + container.clientHeight;
  let best: ContentAnchor | null = null;
  let distance = Infinity;
  const roots = preferred?.dataset.scrollAnchor ? [preferred] : container.querySelectorAll<HTMLElement>('[data-scroll-anchor]');
  for (const root of roots) {
    const rect = root.getBoundingClientRect();
    if (rect.bottom <= top || rect.top >= bottom) continue;
    blocks(root).forEach((el, block) => {
      const bounds = el.getBoundingClientRect();
      if (bounds.bottom <= top || bounds.top >= bottom || bounds.height === 0) return;
      const nextDistance = Math.max(0, bounds.top - top);
      if (nextDistance < distance) {
        distance = nextDistance;
        best = { key: root.dataset.scrollAnchor!, block, offset: bounds.top - top, root,
          prefix: (root.textContent ?? '').slice(0, 160), text: (el.textContent ?? '').slice(0, 160) };
      }
    });
  }
  return best;
}
/** A tool card the reader is opening or closing keeps its header where it is on
 *  screen. The card's own top is measured, because the header of a tall opened
 *  card may be stuck to the top of the view, far from where the card starts. */
export function captureToolCardAnchor(container: HTMLElement, card: HTMLElement): ContentAnchor | null {
  const key = card.dataset.scrollAnchor;
  const head = card.querySelector<HTMLElement>(':scope > .tool-card-head');
  if (!key || !head) return null;
  // The card draws its edge as a border or as padding above the header.
  const edge = card.clientTop + (parseFloat(getComputedStyle(card).paddingTop) || 0);
  return { key, block: 0, offset: head.getBoundingClientRect().top - container.getBoundingClientRect().top - edge,
    root: card, prefix: (card.textContent ?? '').slice(0, 160), text: '', whole: true };
}
export function contentAnchorTop(container: HTMLElement, anchor: ContentAnchor): number | null {
  let root: HTMLElement | undefined = container.contains(anchor.root) ? anchor.root : undefined;
  if (!root) {
    const roots = Array.from(container.querySelectorAll<HTMLElement>('[data-scroll-anchor]'));
    root = roots.find(el => el.dataset.scrollAnchor === anchor.key);
    if (!root) {
      const replacements = roots.filter(el => el.dataset.scrollAnchorAlias === anchor.key
        && (el.textContent ?? '').startsWith(anchor.prefix)
        && (anchor.whole || (blocks(el)[anchor.block]?.textContent ?? '').startsWith(anchor.text)));
      // Never jump to the first of several shared-trigger continuations.
      // An ambiguous replacement falls back to the held row/position instead.
      if (replacements.length === 1) root = replacements[0];
    }
    if (root) { anchor.root = root; anchor.key = root.dataset.scrollAnchor!; }
  }
  const block = root && (anchor.whole ? root : blocks(root)[anchor.block]);
  // A collapsed turn keeps its tool DOM mounted, but hidden content no longer
  // owns a pixel. Use the row fallback instead of anchoring to a zero rect.
  return block?.getClientRects().length ? block.getBoundingClientRect().top : null;
}
