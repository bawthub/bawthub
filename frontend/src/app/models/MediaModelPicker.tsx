"use client";

import { ExternalLink } from "lucide-react";
import { useState } from "react";

import { withoutSettingsPath } from "@/app/(app)/(dashboard)/studio/_lib/providerSettings";
import {
  defaultMediaModel, hasEnded, isLocalMedia, KIND_WORDS, mediaBucket, mediaCompany, mediaConnection, modelFacts,
  modelsOfKind, modelWarning, modelWarningSentence, type MediaKind, reloadMediaModels, useMediaModels, type MediaModel,
} from "./mediaModels";
import { Notice } from "@/lib/ui/Notice";
import RetryButton from "@/app/(app)/(dashboard)/tasks/_components/RetryButton";
import { ModelPickerShell } from "./ModelPickerShell";
import { PROVIDER_META, ProviderIcon } from "./modelProviders";
import { EligibilityDot, PickerRow } from "./pickerParts";
import { useMediaProviders } from "./useMediaProviders";

/** The provider's own page on what is ending and what to use instead. */
export function RetirementLink({ provider, url }: { provider: string; url: string | null | undefined }) {
  if (!url) return null;
  return <a href={url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-label font-medium text-cyan-200 hover:text-cyan-100 pointer-coarse:min-h-11">
    What {mediaCompany(provider)} suggests instead<ExternalLink className="h-3.5 w-3.5 shrink-0" />
  </a>;
}

const amber = (text: string) => <span className="text-amber-200/80">{text}</span>;

/**
 * Pick a picture or video model, in the chat picker's look. "default" chooses
 * the one everything uses; "studio" chooses Studio's own, or null to follow
 * the default. Mount it to open it.
 */
export function MediaModelPicker({ kind, use, value, onPick, onClose, onAddModel }: {
  kind: MediaKind;
  use: "default" | "studio";
  value: number | null;
  onPick: (model: MediaModel | null) => void;
  onClose: () => void;
  /** Shows "Add model"; leave it out for someone who can't add one. */
  onAddModel?: () => void;
}) {
  const [query, setQuery] = useState("");
  const { data } = useMediaProviders();
  const { library, error } = useMediaModels();
  const models = modelsOfKind(library, kind);
  const fallback = defaultMediaModel(library, kind);
  const current = models.find((model) => model.id === value);
  const words = KIND_WORDS[kind];
  const studio = use === "studio";
  const needle = query.trim().toLowerCase();
  const matches = (model: MediaModel) => `${model.display_name} ${model.model_id}`.toLowerCase().includes(needle);
  const capabilities = (provider: string) => data?.providers.find((item) => item.provider === provider);

  const pick = (model: MediaModel | null) => { onPick(model); onClose(); };
  const groups = [...new Set(models.map((model) => model.provider))]
    .map((provider) => ({ provider, models: models.filter((model) => model.provider === provider && !hasEnded(model) && matches(model)) }))
    .filter((group) => group.models.length)
    .sort((a, b) => Number(isLocalMedia(a.provider)) - Number(isLocalMedia(b.provider)) || mediaCompany(a.provider).localeCompare(mediaCompany(b.provider)));
  const facts = models.some((model) => model.seconds !== null || model.price_usd !== null);

  return (
    <ModelPickerShell query={query} onQuery={setQuery} onClose={onClose} onAddModel={onAddModel}
      subtitle={studio ? `For ${words.many} you make in Studio` : kind === "image" ? "Default for pictures · bots, selfies and Studio" : "Default for video · used by Studio"}
      footerNote={`${studio ? "Only changes Studio. The default for bots is in Settings → Models." : `Applies from the next ${words.one}.`}${facts && kind === "image" ? " Times come from your own recent pictures. A price shows only if the provider's model list includes it." : ""}`}>
      {studio && !needle && fallback ? <div className="mb-1">
        <PickerRow title={`Default · ${fallback.display_name}`} selected={!current && !hasEnded(fallback)} disabled={hasEnded(fallback)}
          detail={modelWarning(fallback) ? amber(modelWarning(fallback)!) : "Follows Settings → Models"} onClick={() => pick(null)} />
      </div> : null}

      {current && hasEnded(current) && matches(current) ? <section className="mb-1.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 px-2 py-1.5">
          <p className="text-caption font-medium uppercase tracking-wide text-amber-300/80">Current selection</p>
          <RetirementLink provider={current.provider} url={capabilities(current.provider)?.retirement_url} />
        </div>
        <PickerRow title={current.display_name} detail={amber(modelWarning(current)!)} selected disabled onClick={() => {}} />
      </section> : !studio && !needle && current && modelWarning(current) ? <div className="mb-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-amber-300/25 bg-amber-400/[0.06] px-3 py-2">
        <p className="min-w-0 text-label text-amber-100">{current.display_name}: {modelWarningSentence(current)}</p>
        <RetirementLink provider={current.provider} url={capabilities(current.provider)?.retirement_url} />
      </div> : null}

      {groups.map((group) => {
        const bucket = mediaBucket(group.provider);
        const provider = capabilities(group.provider);
        const off = provider?.configured === false ? withoutSettingsPath(provider.unavailable_reason, !!onAddModel) || "Not set up" : null;
        return <section key={group.provider} className="mb-1.5">
          <div className="sticky top-0 z-[1] flex items-center gap-1.5 rounded-lg bg-slate-900 px-2 py-1.5">
            <ProviderIcon provider={bucket} size={15} />
            <span className="truncate text-caption font-medium uppercase tracking-wide" style={{ color: `color-mix(in srgb, ${(PROVIDER_META[bucket] ?? PROVIDER_META.other).accent} 80%, white)` }}>
              {mediaConnection(group.provider)}
            </span>
            <EligibilityDot eligibility={provider ? { eligible: !off, state: isLocalMedia(group.provider) ? "local" : "ok", reason: off } : null} />
            <span className="ml-auto text-caption tabular-nums text-white/25">{group.models.length}</span>
          </div>
          <div className="mt-0.5 grid grid-cols-1 gap-0.5 sm:grid-cols-2 sm:gap-x-1">
            {group.models.map((model) => {
              const selected = model.id === current?.id;
              const warning = modelWarning(model);
              return <PickerRow key={model.id} title={model.display_name} selected={selected} disabled={Boolean(off) && !selected}
                detail={off ? <span className="text-rose-200/70">{off}</span> : warning ? amber(warning) : modelFacts(model) || null} onClick={() => pick(model)} />;
            })}
          </div>
        </section>;
      })}

      {groups.length ? null : error ? <Notice tone="error" className="m-2" action={<RetryButton onRetry={reloadMediaModels} />}>{error}</Notice> : <p className="px-3 py-8 text-center text-label text-white/40">{!library ? "Loading models…" : needle ? "No models match your search." : `No ${words.one} models yet. ${onAddModel ? "Add one below." : "An admin can add one in Settings → Models."}`}</p>}
    </ModelPickerShell>
  );
}
