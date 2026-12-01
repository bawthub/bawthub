"use client";

/** The draggable divider between the workspace rail and the diff pane. */
export function PaneResizeHandle({
  label,
  onPointerDown,
}: {
  label: string;
  onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => void;
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      tabIndex={0}
      onPointerDown={onPointerDown}
      className="group relative flex w-1 shrink-0 cursor-col-resize items-stretch focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70"
      style={{ touchAction: "none" }}
    >
      <span className="absolute inset-y-0 left-1/2 w-4 -translate-x-1/2" aria-hidden />
      <span className="pointer-events-none mx-auto w-px bg-transparent transition-colors group-hover:bg-sky-300/50 group-focus-visible:bg-sky-300/50" />
    </div>
  );
}
