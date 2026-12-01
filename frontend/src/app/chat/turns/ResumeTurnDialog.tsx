import { useId, useRef, useState } from "react";
import { FormSheet } from "@/lib/ui/FormSheet";
import { useFocusTrap } from "@/app/diffs/useFocusTrap";
import { RESUME_INSTRUCTION } from "./resumeTurn";

export function ResumeTurnDialog({ onClose, onSubmit }: {
  onClose: () => void;
  onSubmit: (instruction: string) => void;
}) {
  const [instruction, setInstruction] = useState(RESUME_INSTRUCTION);
  const inputId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  useFocusTrap(formRef);
  return <FormSheet title="Resume this turn" zClassName="z-[1200]" onClose={onClose}
    description={<span className="text-white/70">Interrupt the silent model call, not the whole turn. Continue in the existing session; recovery is best-effort.</span>}>
    <form ref={formRef} className="space-y-4" onSubmit={(event) => {
      event.preventDefault();
      if (instruction.trim()) onSubmit(instruction.trim());
    }}>
      <label htmlFor={inputId} className="block text-body font-medium text-white/90">Continuation instruction</label>
      <textarea id={inputId} value={instruction} onChange={(event) => setInstruction(event.target.value)} rows={5}
        className="w-full rounded-xl border border-white/20 bg-white/5 p-3 text-reading text-white/90 focus-visible:outline-2 focus-visible:outline-cyan-200" />
      <p className="text-body text-white/70">Completed work stays in the session. An acknowledgement means the instruction was submitted—not that the model has recovered. An uncertain result will not be automatically resent.</p>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" onClick={onClose} className="min-h-11 rounded-lg px-4 text-white/80 hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-white">Cancel</button>
        <button type="submit" disabled={!instruction.trim()} className="min-h-11 rounded-lg bg-white/10 px-4 font-medium text-white/90 hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-cyan-200 disabled:cursor-not-allowed disabled:opacity-40">Resume this turn</button>
      </div>
    </form>
  </FormSheet>;
}
