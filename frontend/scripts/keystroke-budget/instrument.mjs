// In-page probes for the keystroke budget test (TASK-3290). `installProbes`
// runs in the browser before the app loads (page.addInitScript), so it can
// stand in for the React DevTools hook and see every commit.
//
// While recording, two things are collected for each window.__ksb.allowed
// selector list (the regions a keystroke or token may touch):
//   renders   - React components that rendered in a commit, outside the allowed
//               regions (named, with a short owner path)
//   mutations - DOM changes outside the allowed regions
// Style and layout work is measured from the Chrome trace by the runner.

export function installProbes() {
  const state = { recording: false, allowed: [], renders: [], mutations: [], commits: 0 };
  window.__ksb = state;

  // --- React: a minimal DevTools hook ---------------------------------------
  const COMPONENT_TAGS = new Set([0, 1, 11, 14, 15]); // function, class, forwardRef, memo, simple memo
  const PERFORMED_WORK = 1;
  const nameOf = (fiber) => {
    const type = fiber.type?.type ?? fiber.type?.render ?? fiber.type;
    return fiber.type?.displayName || type?.displayName || type?.name || "Anonymous";
  };
  const domOf = (fiber) => {
    // First host node below the component, else the nearest one above it.
    for (let f = fiber.child; f; f = f.child) if (f.tag === 5 || f.tag === 6) return f.stateNode;
    for (let f = fiber.return; f; f = f.return) if (f.tag === 5) return f.stateNode;
    return null;
  };
  const ownerPath = (fiber) => {
    const names = [];
    for (let f = fiber.return; f && names.length < 4; f = f.return) {
      if (COMPONENT_TAGS.has(f.tag)) names.push(nameOf(f));
    }
    return names.join(" < ");
  };
  // Why a component rendered: changed props, changed hook state, changed context
  // (with the fields that changed), or a parent that re-rendered it.
  const why = (fiber) => {
    const prev = fiber.alternate;
    if (!prev) return " [mounted]";
    const reasons = [];
    if (prev.memoizedProps !== fiber.memoizedProps) {
      const a = prev.memoizedProps || {}, b = fiber.memoizedProps || {};
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);
      if (keys.length) reasons.push(`props: ${keys.slice(0, 4).join(",")}`);
    }
    let hook = 0;
    for (let h = fiber.memoizedState, p = prev.memoizedState; h && p; h = h.next, p = p.next, hook++) {
      if (h.memoizedState !== p.memoizedState && typeof h.memoizedState !== "object") { reasons.push(`hook ${hook}`); break; }
      if (h.queue && h.memoizedState !== p.memoizedState) { reasons.push(`state hook ${hook}`); break; }
    }
    for (let c = fiber.dependencies?.firstContext, p = prev.dependencies?.firstContext; c && p; c = c.next, p = p.next) {
      if (c.context !== p.context || Object.is(c.memoizedValue, p.memoizedValue)) continue;
      const a = Object(p.memoizedValue), b = Object(c.memoizedValue);
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !Object.is(a[k], b[k]));
      reasons.push(`context ${c.context.displayName || ""}{${keys.slice(0, 4).join(",")}}`);
    }
    return ` [${reasons.join("; ") || "parent"}]`;
  };
  const inAllowed = (node) => {
    const el = node && node.nodeType === 1 ? node : node?.parentElement;
    if (!el || !el.isConnected) return true; // detached: removed in this commit, not visible work
    return state.allowed.some((sel) => el.closest(sel));
  };
  // Walk the committed tree the way React DevTools does: a subtree whose child
  // pointer is shared with the previous tree was not touched by this commit.
  const walk = (next, prev, out) => {
    if (COMPONENT_TAGS.has(next.tag) && (prev === null || (next.flags & PERFORMED_WORK))) out.push(next);
    if (prev && next.child === prev.child) return;
    for (let child = next.child; child; child = child.sibling) walk(child, prev ? child.alternate : null, out);
  };
  const onCommit = (root) => {
    if (!state.recording) return;
    state.commits++;
    const rendered = [];
    const current = root.current;
    walk(current, current.alternate, rendered);
    for (const fiber of rendered) {
      const node = domOf(fiber);
      if (inAllowed(node)) continue;
      state.renders.push(`${nameOf(fiber)} (${ownerPath(fiber)}) at step ${state.step}${why(fiber)}`);
    }
  };
  const existing = window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  if (existing) {
    const previous = existing.onCommitFiberRoot?.bind(existing);
    existing.onCommitFiberRoot = (id, root, ...rest) => { onCommit(root); return previous?.(id, root, ...rest); };
  } else {
    let nextId = 1;
    window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
      supportsFiber: true,
      renderers: new Map(),
      inject(renderer) { const id = nextId++; this.renderers.set(id, renderer); return id; },
      onCommitFiberRoot(_id, root) { onCommit(root); },
      onCommitFiberUnmount() {},
      onPostCommitFiberRoot() {},
      checkDCE() {},
    };
  }

  // --- DOM mutations ---------------------------------------------------------
  const describe = (el) => {
    if (!el || el.nodeType !== 1) return el?.parentElement ? describe(el.parentElement) : "#text";
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 3).join(".") : "";
    const data = [...el.attributes].filter((a) => a.name.startsWith("data-")).map((a) => a.name).slice(0, 2).join(",");
    return `${el.tagName.toLowerCase()}${cls ? "." + cls : ""}${data ? `[${data}]` : ""}`;
  };
  new MutationObserver((records) => {
    if (!state.recording) return;
    for (const record of records) {
      if (inAllowed(record.target)) continue;
      state.mutations.push(`${record.type}${record.attributeName ? ":" + record.attributeName : ""} ${describe(record.target)}`);
    }
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
}
