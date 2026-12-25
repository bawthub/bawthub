import { useState, type ReactNode } from "react";

/** One group of raw rows under the turn's cards. */
export function RawSection({ title, count, note, children }: {
  title: string; count: number; note?: ReactNode; children: ReactNode;
}) {
  return <section className="rounded-2xl border border-white/[0.08] bg-white/[0.025] p-3">
    <h3 className="text-caption uppercase tracking-[0.16em] text-white/65">{title} ({count})</h3>
    {note}
    {count > 0 ? <ol className="mt-2 space-y-2">{children}</ol> : children}
  </section>;
}

/** A raw item that opens in place. `render` builds a heavy body only once it is open. */
export function RawRow({ label, preview, children, render }: {
  label: ReactNode; preview?: string; children?: ReactNode; render?: () => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return <li>
    <details onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group min-w-0 rounded-lg border border-white/10 bg-black/10 p-2">
      <summary className="min-h-11 cursor-pointer rounded-md py-2 text-body text-white/85 focus-visible:outline-2 focus-visible:outline-cyan-300">
        {label}
        {preview ? <span className="block truncate text-white/75 group-open:hidden">{preview}</span> : null}
      </summary>
      {render ? open && render() : children}
    </details>
  </li>;
}

export function RawText({ children }: { children: string }) {
  return <pre className="mt-2 whitespace-pre-wrap border-t border-white/10 pt-2 text-body leading-relaxed text-white/85 [overflow-wrap:anywhere]">{children}</pre>;
}
