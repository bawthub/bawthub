import { Button, Notice } from "@/lib/ui";
import type { EditConflict } from "./useEditDraft";

/** Under an in-place editor whose save was held because the value changed elsewhere. */
export function EditConflictNotice({ conflict }: { conflict: EditConflict | null }) {
  if (!conflict) return null;
  return (
    // An editor can sit in a row that opens and closes on click, Enter and Space.
    <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") e.stopPropagation(); }}>
      <Notice tone="warning" size="sm" live action={<>
        <Button size="sm" variant="secondary" className="touch-hit" onClick={conflict.useTheirs}>Use theirs</Button>
        <Button size="sm" variant="secondary" className="touch-hit" onClick={conflict.keepMine}>Save mine</Button>
      </>}>
        <p>This was changed somewhere else while you were editing, so yours wasn&apos;t saved.</p>
        {conflict.theirs
          ? <p className="max-h-32 overflow-y-auto whitespace-pre-wrap opacity-85">Now: {conflict.theirs}</p>
          : <p className="opacity-85">It&apos;s empty now.</p>}
      </Notice>
    </div>
  );
}
