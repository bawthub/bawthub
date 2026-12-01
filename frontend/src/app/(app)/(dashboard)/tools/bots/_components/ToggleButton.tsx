export function ToggleButton({
  label,
  active,
  onClick,
  disabled = false,
  title,
  activeClassName = "selection-highlight-soft",
}: {
  label: string;
  active: boolean;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  /** Classes for the active state; TASK-1971 tag rows pass the tag's chip color. */
  activeClassName?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={title}
      className={`whitespace-nowrap px-2 py-0.5 rounded-md text-caption border transition-colors ${
        disabled ? "opacity-40 cursor-not-allowed " : ""
      }${
        active
          ? `${activeClassName} border`
          : "bg-white/5 border-white/10 text-white/55 hover:text-white/70"
      }`}
    >
      <span className="text-white/40 mr-1">{active ? "✓" : "·"}</span>
      {label}
    </button>
  );
}
