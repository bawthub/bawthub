import clsx from "clsx";
import { KeyRound, Loader2 } from "lucide-react";
import { useMemo } from "react";
import { BotChip } from "@/app/chat/BotChip";
import ProviderIcon from "@/app/chat/ProviderIcon";
import { derivePalette } from "@/lib/botColorUtils";
import { providerDisplayName } from "@/lib/ui";
import type { CatalogModel, ModelAccessPath, ModelEndpoint } from "@/app/tools/api";
import { botRouteSummary } from "@/app/tools/modelCatalogPresentation";
import type { MovableBot } from "@/app/tools/useBotModelMove";
import { claudeAccountLabel, type ProviderDescriptor } from "@/app/providers/useProviders";

interface MapGroup {
  key: string;
  model: string | null;
  provider: string | null;
  route: { label: string; metered: boolean };
  bots: MovableBot[];
}

/**
 * Who runs what (TASK-2594): one row per model + connection, with the bots on
 * it, so the whole fleet reads at a glance. The connection is in plain words
 * ("Codex subscription", "Claude Code · OpenRouter API key"). Tapping a bot
 * opens the same model picker as the library; drag-and-drop stays in the
 * library, which owns the draggable chips.
 */
export function BotRouteMap({ bots, endpoints, accessPaths, models, accounts = [], movingSlug, onMoveBot }: {
  bots: MovableBot[];
  /** Provider connections, to name which Claude subscription a row uses (TASK-3103). */
  accounts?: readonly ProviderDescriptor[];
  endpoints: ModelEndpoint[];
  accessPaths: ModelAccessPath[];
  models: CatalogModel[];
  movingSlug: string | null;
  onMoveBot: (bot: MovableBot) => void;
}) {
  const groups = useMemo<MapGroup[]>(() => {
    const endpointById = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));
    const modelByKey = new Map(models.map((model) => [model.key, model]));
    const billingByKey = new Map(accessPaths.map((path) => [path.key, path.billing_mode]));
    const byKey = new Map<string, MapGroup>();
    for (const bot of bots) {
      const endpoint = bot.endpoint_id == null ? undefined : endpointById.get(bot.endpoint_id);
      const route = botRouteSummary(bot, endpoint, endpoint ? billingByKey.get(endpoint.access_path_key) : undefined,
        endpoint ? claudeAccountLabel(endpoint.access_path_key, accounts) : undefined);
      const key = endpoint ? `${endpoint.id}:${route.label}` : "none";
      const group = byKey.get(key) ?? {
        key,
        model: endpoint ? modelByKey.get(endpoint.model_key)?.display_name || endpoint.display_name || endpoint.model_key : null,
        provider: endpoint?.access_vendor ?? null,
        route: endpoint ? route : { label: "Not assigned", metered: false },
        bots: [],
      };
      group.bots.push(bot);
      byKey.set(key, group);
    }
    for (const group of byKey.values()) group.bots.sort((a, b) => a.name.localeCompare(b.name));
    return [...byKey.values()].sort((a, b) =>
      Number(Boolean(a.provider)) - Number(Boolean(b.provider))
      || providerDisplayName(a.provider ?? "").localeCompare(providerDisplayName(b.provider ?? ""))
      || (a.model ?? "").localeCompare(b.model ?? "", undefined, { numeric: true })
      || a.route.label.localeCompare(b.route.label));
  }, [bots, endpoints, accessPaths, models, accounts]);

  if (!groups.length) return <p className="rounded-xl border border-white/[0.08] bg-white/[0.025] px-3 py-4 text-caption text-white/45">No bots yet.</p>;

  return <ul className="@container divide-y divide-white/[0.06] overflow-hidden rounded-xl border border-white/[0.08] bg-white/[0.025]" aria-label="Bots by model and connection">
    {groups.map((group) => <li key={group.key}
      className="grid grid-cols-1 gap-2 px-3 py-2.5 @[40rem]:grid-cols-[minmax(0,0.9fr)_minmax(0,1.4fr)] @[40rem]:items-center @[40rem]:gap-4">
      <div className="min-w-0">
        <div className="flex min-w-0 items-center gap-1.5">
          {group.provider ? <ProviderIcon provider={group.provider} className="h-3.5 w-3.5 shrink-0 text-white/55" /> : null}
          {group.model ? <span className="truncate text-body font-medium text-white/85">{group.model}</span> : <span className="text-body text-amber-200/80">No model</span>}
          {group.provider ? <span className="shrink-0 text-caption text-white/35">{providerDisplayName(group.provider)}</span> : null}
        </div>
        <span className={clsx("mt-1 inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-0.5 text-caption", group.route.metered ? "border-amber-300/30 bg-amber-400/10 text-amber-100" : "border-white/10 bg-white/[0.04] text-white/65")}
          title={group.route.metered ? "Billed per call to an API key" : undefined}>
          {group.route.metered ? <KeyRound className="h-3 w-3 shrink-0" aria-hidden /> : null}
          <span className="min-w-0 break-words">{group.route.label}</span>
        </span>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-1.5 pointer-coarse:gap-2">
        {group.bots.map((bot) => <button key={bot.slug} type="button" onClick={() => onMoveBot(bot)} disabled={movingSlug === bot.slug}
          title={`Change ${bot.name}'s model`} aria-label={`${bot.name}: change model`}
          className="inline-flex items-center justify-center rounded-full pointer-coarse:min-h-11 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-cyan-300 disabled:cursor-progress">
          {movingSlug === bot.slug ? <Loader2 className="mr-1 h-3.5 w-3.5 animate-spin text-white/50" /> : null}
          <BotChip name={bot.name} avatar={bot.avatar} palette={bot.color ? derivePalette(bot.color) : null} size="md" uppercase={false} />
        </button>)}
      </div>
    </li>)}
  </ul>;
}
