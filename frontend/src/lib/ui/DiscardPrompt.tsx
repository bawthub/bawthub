import { Button } from "./Button";

/** Takes the place of a dialog's footer when it is closed with unsaved changes. */
export function DiscardPrompt({ onDiscard, onKeep, buttonClassName }: { onDiscard: () => void; onKeep: () => void; buttonClassName?: string }) {
  return (
    <div role="alertdialog" aria-label="Discard changes" className="flex w-full flex-wrap items-center gap-2">
      <p className="min-w-0 flex-1 text-body text-amber-100">Discard unsaved changes?</p>
      <Button size="sm" variant="danger" autoFocus className={buttonClassName} onClick={onDiscard}>Discard</Button>
      <Button size="sm" variant="secondary" className={buttonClassName} onClick={onKeep}>Keep editing</Button>
    </div>
  );
}
