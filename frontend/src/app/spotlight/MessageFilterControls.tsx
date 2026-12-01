import { BotSelect } from "@/app/chat/BotSelect";
import type { BotRecord } from "@/lib/useBots";
import { isSearchableBot } from "@/lib/botTags";
import { CONTROL } from "./SearchControls";
import { setMessageFilter, type ParsedMessageQuery } from "./messageQuery";

interface Props {
  bots: BotRecord[];
  parsed: ParsedMessageQuery;
  query: string;
  userId: string | null;
  onQuery: (query: string) => void;
}

const CHIP = `${CONTROL} !min-h-9 !px-2.5 text-caption`;
const ON = "bg-sky-300/10 !text-sky-100";

/** From/In facets for Messages (TASK-1301). They read their value from the
 *  parsed query and write back by rewriting its `from:`/`in:` tokens. */
export default function MessageFilterControls({ bots, parsed, query, userId, onQuery }: Props) {
  // Private and no_global_search bots are excluded server-side; don't offer a choice that is always empty.
  const searchable = bots.filter(isSearchableBot);
  const author = parsed.author;
  const fromMe = author?.type === "user" && author.id === userId;
  const fromBot = author?.type === "bot" ? author.id : null;
  const set = (key: "from" | "in", value: string | null) => onQuery(setMessageFilter(query, key, value));
  return <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
    <div className="text-caption font-medium text-white/70">
      <span id="spotlight-from">Message from</span>
      <div role="group" aria-labelledby="spotlight-from" className="mt-1 flex flex-wrap items-center gap-1">
        <button type="button" aria-pressed={!author && !parsed.error} className={`${CHIP} ${!author && !parsed.error ? ON : ""}`} onClick={() => set("from", null)}>Anyone</button>
        <button type="button" aria-pressed={fromMe} disabled={!userId} title={userId ? undefined : "Select a user first"} className={`${CHIP} disabled:opacity-50 ${fromMe ? ON : ""}`} onClick={() => set("from", "me")}>Me</button>
        <BotSelect bots={searchable} value={fromBot} onChange={(slug) => set("from", slug)} groupByKind size="sm" zClassName="z-[2100]"
          ariaLabel="Message from bot" placeholder={author?.type === "user" && !fromMe ? `user ${author.id}` : "A bot"} />
      </div>
    </div>
    <div className="text-caption font-medium text-white/70">
      <span id="spotlight-in">In conversations with</span>
      <div role="group" aria-labelledby="spotlight-in" className="mt-1 flex flex-wrap items-center gap-1">
        <button type="button" aria-pressed={!parsed.inBot} className={`${CHIP} ${!parsed.inBot ? ON : ""}`} onClick={() => set("in", null)}>Any bot</button>
        <BotSelect bots={searchable} value={parsed.inBot ?? null} onChange={(slug) => set("in", slug)} groupByKind size="sm" zClassName="z-[2100]"
          ariaLabel="In conversations with bot" placeholder={parsed.inBot ?? "A bot"} />
      </div>
    </div>
  </div>;
}
