import { LoaderCircle, Pencil, Undo2, WandSparkles } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/lib/ui";
import { INPUT, LABEL } from "./styles";
import { useGrowingTextarea } from "./useGrowingTextarea";
import type { PromptWriter } from "./usePromptWriter";

const REQUEST_MIN_PX = 44;
const REQUEST_MAX_PX = 96;
/** The server's limit. */
const REQUEST_MAX_CHARS = 4000;
const BUTTON = "min-h-11 flex-auto whitespace-nowrap !px-3.5 aria-disabled:opacity-50 @[32rem]:flex-none";

/**
 * Under a bot's prompt, wherever one is edited: write it from a description,
 * refine it by saying what should change, and undo those one at a time.
 */
export function PromptWriterRow({ writer, blank, canWrite = true, existing = false }: {
  writer: PromptWriter;
  /** Nothing is in the box yet. */
  blank: boolean;
  /** False while there is no model to write with. */
  canWrite?: boolean;
  /** The bot exists: its prompt is refined, not written, and kept by Save. */
  existing?: boolean;
}) {
  const id = useId();
  const noteId = `${id}-note`;
  const panelId = `${id}-panel`;
  const [open, setOpen] = useState(false);
  const [request, setRequest] = useState("");
  const firstRef = useRef<HTMLButtonElement | null>(null);
  const refineRef = useRef<HTMLButtonElement | null>(null);
  const { busy, last } = writer;
  // Emptying the box closes the panel, so it can't reopen and take the focus while the user types.
  if (blank && open) setOpen(false);
  const shown = open && !blank;

  const [undone, setUndone] = useState(0);
  const undo = () => void writer.undo().then((done) => { if (done) setUndone((count) => count + 1); });
  // The last Undo takes its button away; stay in the row.
  useEffect(() => { if (undone && !firstRef.current) refineRef.current?.focus({ preventScroll: true }); }, [undone]);

  // Write and Undo are one button in one place, so the focus stays on it.
  const first = (last || !existing) && (
    // aria-disabled while writing, because a disabled button would drop the focus.
    <Button key="first" ref={firstRef} variant="secondary" size="lg" aria-describedby={noteId} className={BUTTON}
      disabled={busy === "change" || (!last && (blank || !canWrite))} aria-disabled={busy === "write" || undefined}
      onClick={() => { if (last) undo(); else if (!busy) writer.write(); }}>
      {last ? <Undo2 className="h-4 w-4" aria-hidden />
        : busy === "write" ? <LoaderCircle className="h-4 w-4 animate-spin" aria-hidden />
        : <WandSparkles className="h-4 w-4" aria-hidden />}
      {last ? "Undo" : writer.failed?.job === "write" ? "Try again" : "Write the prompt for me"}
    </Button>
  );
  const refine = !blank && (
    <Button key="refine" ref={refineRef} variant="secondary" size="lg" disabled={!!busy || !canWrite}
      aria-expanded={shown} aria-controls={shown ? panelId : undefined}
      onClick={() => { writer.clearFailure(); setOpen(!open); }}
      className={`${BUTTON} ${shown ? "!bg-[var(--surface-2)] !text-white" : ""}`}>
      <Pencil className="h-4 w-4" aria-hidden />Refine
    </Button>
  );

  return (
    <div className="@container">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {existing ? [refine, first] : [first, refine]}
        <WriterNote id={noteId} writer={writer} blank={blank} existing={existing} />
        {shown && <RefinePanel id={panelId} writer={writer} request={request} setRequest={setRequest} />}
      </div>
    </div>
  );
}

function WriterNote({ id, writer: { busy, failed, last }, blank, existing }: { id: string; writer: PromptWriter; blank: boolean; existing: boolean }) {
  const writeFailed = failed?.job === "write";
  // The last change went through, but a newer one is under way or didn't.
  const pastChange = last && (busy === "change" || failed?.job === "change");
  return (
    <p id={id} role="status" className={`min-w-0 basis-full text-caption leading-relaxed @[32rem]:flex-1 @[32rem]:basis-56 ${writeFailed ? "text-rose-300" : "text-white/65"}`}>
      {busy === "write" ? "Writing a prompt from your description…"
        : writeFailed ? `Couldn't write it: ${failed.reason} Your description is unchanged.`
        : pastChange ? "Undo reverses the previous change."
        : last === "change" ? `Changed as you asked. Refine again, or undo this change.${existing ? " It's kept when you press Save." : ""}`
        : last === "write" ? "Written from your description. Edit anything you like."
        : existing ? (blank ? "" : "Refine changes only what you ask for.")
        : blank ? "Or leave it in your own words. Blank makes a general helper."
        : "Write makes a full prompt from your description. Refine changes only what you ask for."}
    </p>
  );
}

function RefinePanel({ id, writer, request, setRequest }: { id: string; writer: PromptWriter; request: string; setRequest: (request: string) => void }) {
  const requestId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const boxRef = useRef<HTMLTextAreaElement | null>(null);
  useGrowingTextarea(boxRef, request, { min: REQUEST_MIN_PX, max: REQUEST_MAX_PX });
  const changing = writer.busy === "change";
  const failed = writer.failed?.job === "change" ? writer.failed.reason : null;
  useEffect(() => boxRef.current?.focus({ preventScroll: true }), []);
  // On opening, and when an answer makes the prompt or the panel taller. Its scroll margin clears the bottom bar.
  useEffect(() => { if (!changing) panelRef.current?.scrollIntoView({ block: "nearest" }); }, [changing]);

  const apply = async () => {
    if (writer.busy || !request.trim()) return;
    if (!(await writer.change(request.trim()))) return;
    setRequest("");
    // Ready for the next change, unless the user has gone elsewhere meanwhile.
    if (panelRef.current?.contains(document.activeElement)) boxRef.current?.focus({ preventScroll: true });
  };

  return (
    <div ref={panelRef} id={id} className="mt-1.5 min-w-0 basis-full scroll-mb-24 space-y-1.5 rounded-xl border border-white/10 bg-black/25 p-3">
      <label htmlFor={requestId} className={`block ${LABEL}`}>What should change?</label>
      <div className="flex flex-wrap items-end gap-2">
        <textarea ref={boxRef} id={requestId} rows={1} value={request} maxLength={REQUEST_MAX_CHARS} readOnly={changing}
          onChange={(event) => { writer.clearFailure(); setRequest(event.target.value); }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void apply();
          }}
          placeholder="Be stricter about asking before it guesses"
          className={`!w-auto flex-[1_1_16rem] resize-none read-only:opacity-60 ${INPUT}`} />
        <Button variant="primary" size="lg" disabled={!request.trim()} aria-disabled={changing || undefined} onClick={() => void apply()}
          className="min-h-11 flex-[1_1_100%] whitespace-nowrap aria-disabled:opacity-50 @[32rem]:flex-none">
          {changing ? <><LoaderCircle className="h-4 w-4 animate-spin" aria-hidden />Changing…</> : "Change it"}
        </Button>
      </div>
      {failed && <p role="alert" className="text-caption text-rose-300">{`Couldn't change it: ${failed} Your prompt is the same as before.`}</p>}
    </div>
  );
}
