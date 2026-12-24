import { X } from "lucide-react";

/** TASK-2490: clears typed text only; attachments keep their own ×. */
export default function ComposerClearButton({ onClear }: { onClear: () => void }) {
  return (
    <button
      type="button"
      onMouseDown={(e) => e.preventDefault()}
      onClick={onClear}
      aria-label="Clear message"
      title="Clear message"
      className="absolute right-0 top-0 flex h-7 w-7 items-center justify-center rounded-full text-white/45 hover:bg-white/10 hover:text-white/80"
    >
      <X className="h-4 w-4" />
    </button>
  );
}
