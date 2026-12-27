"use client";

import clsx from "clsx";
import { Check, Clapperboard, Ellipsis, Image as ImageIcon, MessageSquare, Plus } from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import RetryButton from "@/app/(app)/(dashboard)/tasks/_components/RetryButton";
import type { ModelKind } from "@/app/models/AddLibraryModelDialog";
import { MediaModelOptions } from "@/app/models/MediaModelOptions";
import { MediaModelPicker } from "@/app/models/MediaModelPicker";
import {
  changeMediaDefault, defaultMediaModel, isLocalMedia, KIND_WORDS, mediaConnection, mediaVendor, modelFacts, modelsOfKind,
  modelWarning, modelWarningSentence, reloadMediaModels, useMediaModels, type MediaKind, type MediaModel,
} from "@/app/models/mediaModels";
import ProviderIcon from "@/app/models/ProviderIcon";
import { ModelAndRoute } from "@/app/tools/BotRouteMap";
import { Notice } from "@/lib/ui/Notice";

const ICONS = { chat: MessageSquare, image: ImageIcon, video: Clapperboard };
const BAND = "flex min-h-12 items-center gap-2.5 bg-white/[0.06] py-1.5 pl-3 pr-1.5";

/** The title band over one kind of model: `large` in the library, and with `onAdd` it also adds one. */
export function KindBand({ kind, title, titleId, subtitle, large, onAdd, className }: {
  kind: ModelKind; title: string; titleId: string; subtitle: string; large?: boolean; onAdd?: () => void; className?: string;
}) {
  const Icon = ICONS[kind];
  return <header className={clsx(BAND, className)}>
    <span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-white/10 bg-black/20 text-white/80"><Icon className="h-4 w-4" /></span>
    <div className="min-w-0 flex-1">
      <h3 id={titleId} className={clsx("truncate font-semibold text-white", large ? "text-subtitle" : "text-body")}>{title}</h3>
      <p className="truncate text-caption text-white/55">{subtitle}</p>
    </div>
    {onAdd ? <button type="button" onClick={onAdd} aria-haspopup="dialog" aria-label={`Add a ${kind === "chat" ? "chat" : KIND_WORDS[kind].one} model`}
      className="inline-flex min-h-10 shrink-0 items-center gap-1 whitespace-nowrap rounded-md px-2 text-caption font-medium text-cyan-200 hover:bg-cyan-400/10 focus-visible:outline-2 focus-visible:outline-cyan-300 pointer-coarse:min-h-11">
      <Plus className="h-3.5 w-3.5" /> Add model
    </button> : null}
  </header>;
}

/** One kind's box: its band, then its rows. */
export function KindPanel({ children, className, ...band }: Omit<Parameters<typeof KindBand>[0], "titleId"> & { children: ReactNode }) {
  const titleId = useId();
  return <section aria-labelledby={titleId} className={clsx("min-w-0 overflow-hidden rounded-xl border border-white/[0.14] bg-white/[0.025]", className)}>
    <KindBand {...band} titleId={titleId} className="border-b border-white/[0.08]" />
    {children}
  </section>;
}

/** Stands in for the rows while there are none to show. */
function Unloaded({ error }: { error: string | null }) {
  return error ? <Notice tone="error" size="sm" className="m-2.5" action={<RetryButton onRetry={reloadMediaModels} />}>{error}</Notice>
    : <p role="status" className="px-3 py-4 text-caption text-white/45">Loading models…</p>;
}

/** Who runs what: the picture or video model everything uses unless told otherwise. Without `onAdd` it can only be read. */
export function MediaDefaultPanel({ kind, onAdd }: { kind: MediaKind; onAdd?: () => void }) {
  const { library, error } = useMediaModels();
  const [picking, setPicking] = useState(false);
  const words = KIND_WORDS[kind];
  const model = defaultMediaModel(library, kind);
  const warning = model ? modelWarningSentence(model, !!onAdd) : null;
  return <KindPanel kind={kind} title={words.title} subtitle={kind === "image" ? "Used by bots, selfies and Studio" : "Used by Studio"}>
    {!library ? <Unloaded error={error} /> : <div className="flex items-center justify-between gap-3 px-3 py-2.5">
      {model ? <ModelAndRoute group={{ model: model.display_name, provider: mediaVendor(model.provider), route: { label: mediaConnection(model.provider), metered: !isLocalMedia(model.provider) } }} warning={warning} />
        : <p className="min-w-0 text-body text-white/55">{modelsOfKind(library, kind).length ? `None of your ${words.one} models can run yet. ${onAdd ? "Add" : "An admin needs to add"} a provider's key first.` : `No ${words.one} model yet.`}</p>}
      {onAdd ? <button type="button" onClick={() => (model ? setPicking(true) : onAdd())} aria-haspopup="dialog" aria-label={model ? `Change the default model for ${words.many}` : `Add a ${words.one} model`}
        className="inline-flex shrink-0 touch-manipulation items-center rounded-full border border-white/15 bg-white/[0.05] px-3 py-1 text-label font-medium text-white/75 hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-cyan-300 pointer-coarse:min-h-11">
        {!model ? "Add model" : warning ? "Pick another" : "Change"}
      </button> : null}
    </div>}
    {picking && model && onAdd ? <DefaultPicker model={model} onClose={() => setPicking(false)} onAdd={() => { setPicking(false); onAdd(); }} /> : null}
  </KindPanel>;
}

function DefaultPicker({ model, onClose, onAdd }: { model: MediaModel; onClose: () => void; onAdd: () => void }) {
  return <MediaModelPicker kind={model.kind} use="default" value={model.id} onClose={onClose} onAddModel={onAdd}
    onPick={(picked) => { if (picked && picked.id !== model.id) void changeMediaDefault(picked); }} />;
}

/** Model library: every picture or video model, the default first. Without `onAdd` it can only be read. */
export function MediaLibraryPanel({ kind, onAdd }: { kind: MediaKind; onAdd?: () => void }) {
  const { library, error } = useMediaModels();
  const [managing, setManaging] = useState<number | null>(null);
  const [picking, setPicking] = useState(false);
  const words = KIND_WORDS[kind];
  const fallback = defaultMediaModel(library, kind);
  const models = modelsOfKind(library, kind).toSorted((a, b) => Number(b.id === fallback?.id) - Number(a.id === fallback?.id));
  const managed = models.find((model) => model.id === managing);
  return <KindPanel kind={kind} title={kind === "image" ? "Picture models" : "Video models"} large onAdd={onAdd}
    subtitle={library ? `${models.length} model${models.length === 1 ? "" : "s"}` : error ? "Not loaded" : "Loading…"}>
    {!library ? <Unloaded error={error} /> : models.length ? <ul className="divide-y divide-white/[0.06]">
      {models.map((model) => <MediaModelRow key={model.id} model={model} isDefault={model.id === fallback?.id} onManage={onAdd && (() => setManaging(model.id))} />)}
    </ul> : <p className="px-3 py-4 text-caption text-white/45">No {words.one} models yet.</p>}
    {managed && onAdd ? <MediaModelOptions model={managed} isDefault={managed.id === fallback?.id} onClose={() => setManaging(null)}
      onPickDefault={() => { setManaging(null); setPicking(true); }} /> : null}
    {picking && fallback && onAdd ? <DefaultPicker model={fallback} onClose={() => setPicking(false)} onAdd={() => { setPicking(false); onAdd(); }} /> : null}
  </KindPanel>;
}

function MediaModelRow({ model, isDefault, onManage }: { model: MediaModel; isDefault: boolean; onManage?: () => void }) {
  const warning = modelWarning(model);
  const facts = isLocalMedia(model.provider) ? "" : modelFacts(model);
  return <li className="flex min-h-14 items-center gap-2.5 pl-3 pr-1 hover:bg-white/[0.02]">
    <ProviderIcon provider={mediaVendor(model.provider)} className="h-4 w-4 shrink-0 text-white/55" />
    <div className="min-w-0 flex-1 py-1.5">
      <div className="flex min-w-0 items-center gap-2">
        <h4 className="truncate text-body font-medium text-white/85" title={model.model_id}>{model.display_name}</h4>
        {isDefault ? <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-cyan-300/30 bg-cyan-400/10 px-2 py-0.5 text-caption text-cyan-100"><Check className="h-3 w-3" />Default</span> : null}
      </div>
      <p className="truncate text-caption text-white/45">{mediaConnection(model.provider)}{warning ? <> · <span className="text-amber-200/80">{warning}</span></> : facts ? ` · ${facts}` : null}</p>
    </div>
    {onManage ? <button type="button" onClick={onManage} aria-haspopup="dialog" aria-label={`Manage ${model.display_name}`} title="Model options"
      className="grid h-11 w-11 shrink-0 place-items-center rounded-md text-white/45 hover:bg-white/[0.07] hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300"><Ellipsis className="h-4.5 w-4.5" /></button> : null}
  </li>;
}
