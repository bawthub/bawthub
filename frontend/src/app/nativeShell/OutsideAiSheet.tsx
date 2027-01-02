import { X } from "lucide-react";
import { EditorDialog } from "@/lib/ui";
import type { OutsideAiCompany } from "@/lib/outsideAi";
import { answerOutsideAi, useOutsideAi } from "./outsideAi";

const WIDE_BUTTON = "inline-flex min-h-11 w-full items-center justify-center rounded-lg px-4 text-body focus-visible:outline-2 focus-visible:outline-cyan-300";

/** "Olive, Basil and chat summaries"; a connected company nothing uses yet says so. */
export function usesText({ bots, uses }: Pick<OutsideAiCompany, "bots" | "uses">): string {
  const all = [...bots, ...uses];
  if (!all.length) return "Connected, not used yet";
  const text = new Intl.ListFormat("en", { type: "conjunction" }).format(all);
  return text[0].toUpperCase() + text.slice(1);
}

/** TASK-4766: asks before the iPhone app sends anything a server passes to outside companies. */
export default function OutsideAiSheet() {
  const asking = useOutsideAi((s) => s.asking);
  const companies = useOutsideAi((s) => s.companies);
  return asking && companies?.length ? <Question companies={companies} /> : null;
}

function Question({ companies }: { companies: OutsideAiCompany[] }) {
  const no = () => answerOutsideAi(false);
  const title = "Your server uses outside AI services";
  return (
    <EditorDialog label={title} size="form" onClose={no} bodyClassName="flex flex-col gap-4 px-4 py-4 text-body text-white/85 sm:px-6"
      header={(
        <>
          <h2 className="flex-1 text-body font-semibold text-white">{title}</h2>
          <button type="button" aria-label="Close" onClick={no}
            className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-white/70 hover:bg-white/[0.06]">
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
        </>
      )}>
      <p>
        Depending on the bot or feature, your server may send these companies what you type, say or share, along with
        relevant chat history and memories.
      </p>
      <ul className="flex flex-col gap-2">
        {companies.map((company) => (
          <li key={company.id} className="rounded-lg border border-white/10 px-3 py-2">
            <span className="block font-semibold text-white">{company.name}</span>
            <span className="text-caption text-white/70">{usesText(company)}</span>
          </li>
        ))}
      </ul>
      <p>Each company handles it under its own terms. If your server adds another one, you&apos;ll be asked again.</p>
      <div className="flex flex-col gap-2 border-t border-white/[0.08] pt-4">
        <button type="button" onClick={() => answerOutsideAi(true, companies)} className={`${WIDE_BUTTON} bg-violet-600 font-medium text-white hover:bg-violet-500`}>
          Allow
        </button>
        <button type="button" onClick={no} className={`${WIDE_BUTTON} border border-white/10 text-white/85 hover:bg-white/[0.06]`}>
          Not now
        </button>
        <p className="text-caption text-white/60">Not now sends nothing and keeps your message in the box. You can still read your chats.</p>
      </div>
    </EditorDialog>
  );
}
