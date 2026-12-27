import { ChevronDown } from "lucide-react";
import { type ReactNode, useId } from "react";
import { CARD, FIELD, HINT, WARN, WARN_BORDER } from "./styles";

/** Everything a new bot already has a sensible value for, behind one line that says what those are. */
export function AdvancedFold({ open, onToggle, summary, children }: {
  open: boolean;
  onToggle: () => void;
  summary: string[];
  children: ReactNode;
}) {
  const bodyId = useId();
  return (
    <section className={`scroll-mt-[72px] overflow-hidden ${CARD}`}>
      <button type="button" aria-expanded={open} aria-controls={open ? bodyId : undefined} onClick={onToggle}
        className="flex min-h-[50px] w-full items-center gap-2.5 px-4 py-2 text-left hover:bg-white/[0.055] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-cyan-300 @[36rem]:px-6">
        <span className="shrink-0 text-body font-semibold text-white">Advanced</span>
        <span className="min-w-0 flex-1 text-balance break-words text-right text-caption text-white/65">
          {/* The dot stays with the item before it, so a wrapped line never starts with one. */}
          {summary.join("\u00a0· ")}
        </span>
        <ChevronDown aria-hidden className={`h-4 w-4 shrink-0 text-white/60 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>
      {open && <div id={bodyId} className="border-t border-white/10 p-3 @[36rem]:p-4">{children}</div>}
    </section>
  );
}

export function FormGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="overflow-hidden rounded-xl border border-white/10 bg-black/20">
      <h3 className="border-b border-white/10 bg-white/[0.03] px-[14px] py-2.5 text-body font-semibold text-white">{title}</h3>
      <div className="px-[14px] py-1">{children}</div>
    </section>
  );
}

/** A setting's name and what it does, with its control on the right. */
export function FormRow({ label, note, warn = false, children }: {
  label: string;
  note?: string;
  /** The note says what is wrong. */
  warn?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="flex min-h-[56px] items-center gap-3 border-t border-white/[0.07] py-1.5 first:border-t-0">
      <div className="min-w-0 flex-1">
        <div className="text-body leading-snug text-white/90">{label}</div>
        {note && <div className={warn ? WARN : HINT}>{note}</div>}
      </div>
      <div className="flex w-[var(--field)] flex-none justify-end">{children}</div>
    </div>
  );
}

/** A new bot's ID and how it is introduced to the others. */
export function IdentityGroup({ slug, slugId, follows, issue, onSlug, onSlugBlur, description, onDescription }: {
  slug: string;
  slugId: string;
  /** The ID still comes from the name. */
  follows: boolean;
  issue?: string;
  onSlug: (slug: string) => void;
  onSlugBlur?: () => void;
  description: string;
  onDescription: (description: string) => void;
}) {
  const noteId = useId();
  const introId = useId();
  return (
    <FormGroup title="Identity">
      <div className="space-y-1.5 py-2.5">
        <label htmlFor={slugId} className="block text-body text-white/90">Bot ID</label>
        <input id={slugId} value={slug} onChange={(event) => onSlug(event.target.value)} onBlur={onSlugBlur}
          placeholder="garden-helper" autoComplete="off" autoCapitalize="none" spellCheck={false}
          aria-invalid={issue ? true : undefined} aria-describedby={noteId}
          className={`font-mono ${FIELD} ${issue ? WARN_BORDER : ""}`} />
        <p id={noteId} role="status" className={issue ? WARN : HINT}>
          {issue ?? (follows ? "Follows the name. Used in links and commands." : "Used in links and commands. Clear it to follow the name again.")}
        </p>
      </div>
      <div className="space-y-1.5 border-t border-white/[0.07] py-2.5">
        <label htmlFor={introId} className="block text-body text-white/90">Introduction for your other bots</label>
        <textarea id={introId} rows={2} value={description} onChange={(event) => onDescription(event.target.value)}
          placeholder="What it's good at, in a line or two" className={`resize-y !py-2 ${FIELD}`} />
      </div>
    </FormGroup>
  );
}
