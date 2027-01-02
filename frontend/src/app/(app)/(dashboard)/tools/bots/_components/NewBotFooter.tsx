import { useState } from "react";
import { Button } from "@/lib/ui";

/** Always in view: what the draft still needs, and what can be done with it. */
export function NewBotFooter({ needs, dirty, creating, onStartOver, onClose, onCreate }: {
  /** What is missing, in words ("a name"); empty until Create has been tried. */
  needs: string[];
  dirty: boolean;
  creating: boolean;
  onStartOver: () => void;
  onClose: () => void;
  onCreate: () => void;
}) {
  const [clearing, setClearing] = useState(false);
  const asking = clearing && dirty;
  const missing = needs.length > 0 ? `Still needs ${new Intl.ListFormat("en").format(needs)}` : null;
  const urgent = asking || (missing !== null && !creating);
  const status = asking ? "Clear everything you've typed?"
    : creating ? "Creating your bot…"
    : missing ?? (dirty ? "Your draft is kept until you create it" : "");
  const quiet = "min-h-11 @max-[36rem]:!px-2";
  return (
    <div data-pinned-bar="" className="sticky bottom-0 z-30 pt-1">
      <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-white/10 bg-slate-950/92 px-3 py-2 shadow-[0_-8px_24px_rgba(0,0,0,0.35)] backdrop-blur-xl">
        <span role="status" className={`flex min-w-0 flex-1 items-center gap-2 text-caption text-white/75 ${urgent ? "basis-full px-1 pt-1 @[36rem]:basis-56 @[36rem]:p-0" : "basis-56 @max-[36rem]:sr-only"}`}>
          {!asking && missing && !creating && <span className="h-2 w-2 shrink-0 rounded-full bg-amber-400" aria-hidden />}
          {status}
        </span>
        <div className="flex flex-1 items-center justify-end gap-2 @[36rem]:flex-none">
          {asking ? (
            <>
              <Button variant="secondary" size="lg" autoFocus className="min-h-11" onClick={() => setClearing(false)}>Keep it</Button>
              <Button variant="danger" size="lg" className="min-h-11" onClick={onStartOver}>Clear</Button>
            </>
          ) : (
            <>
              {dirty && <Button variant="secondary" size="lg" className={quiet} onClick={() => setClearing(true)}>Start over</Button>}
              <Button variant="secondary" size="lg" className={quiet} onClick={onClose}>Close</Button>
              <Button variant="primary" size="lg" className="min-h-11 @max-[36rem]:flex-1" onClick={onCreate}>{creating ? "Creating…" : "Create bot"}</Button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
