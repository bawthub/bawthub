"use client";

import { Check, Clapperboard, Image as ImageIcon, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";

import { DialogFrame } from "@/app/tools/ProviderAccessLanes";
import { notify } from "@/lib/notifications/notify";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";
import { Button, Input } from "@/lib/ui";
import { changeMediaDefault, isLocalMedia, KIND_WORDS, mediaCompany, mediaModelsApi, modelFacts, modelWarningSentence, type MediaModel } from "./mediaModels";
import { RetirementLink } from "./MediaModelPicker";
import { useMediaProviders } from "./useMediaProviders";

const ACTION = "inline-flex min-h-11 w-full items-center gap-2.5 rounded-lg border border-white/10 px-3 text-left text-body text-white/80 hover:bg-white/[0.06] disabled:cursor-not-allowed disabled:opacity-40";

/** One picture or video model: make it the default, rename it or remove it. */
export function MediaModelOptions({ model, isDefault, onPickDefault, onClose }: {
  model: MediaModel;
  isDefault: boolean;
  onPickDefault: () => void;
  onClose: () => void;
}) {
  const { data } = useMediaProviders();
  const [name, setName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const words = KIND_WORDS[model.kind];
  const local = isLocalMedia(model.provider);
  const warning = modelWarningSentence(model);
  const facts = local ? "" : modelFacts(model);

  /** Closes once the server agrees. */
  const run = async (action: () => Promise<boolean>) => {
    setBusy(true);
    if (await action()) onClose();
    else setBusy(false);
  };
  const save = (request: () => Promise<unknown>, done: string, failure: string) => run(async () => {
    try {
      await request();
      notify.success(done);
      return true;
    } catch (reason) {
      notifyRequestFailure(reason, failure, { source: "Models" });
      return false;
    }
  });
  const newName = name?.trim() ?? "";
  const Kind = model.kind === "image" ? ImageIcon : Clapperboard;

  return <DialogFrame title={model.display_name} subtitle={[mediaCompany(model.provider), local ? "This computer" : "API key", facts].filter(Boolean).join(" · ")} onClose={onClose} busy={busy}>
    <div className="w-[min(22.5rem,calc(100vw-3.75rem))] space-y-3">
      {warning ? <div className="rounded-xl border border-amber-300/25 bg-amber-400/[0.06] px-3 py-2">
        <p className="text-label text-amber-100">{warning}</p>
        <RetirementLink provider={model.provider} url={data?.providers.find((item) => item.provider === model.provider)?.retirement_url} />
      </div> : null}
      {name === null ? <div className="grid gap-2">
        {isDefault
          ? <button type="button" className={ACTION} disabled={busy} onClick={onPickDefault}><Kind className="h-4 w-4 text-white/50" /> Pick another default for {words.many}</button>
          : <button type="button" className={ACTION} disabled={busy} onClick={() => void run(() => changeMediaDefault(model))}><Check className="h-4 w-4 text-white/50" /> Make default for {words.many}</button>}
        <button type="button" className={ACTION} disabled={busy} onClick={() => setName(model.display_name)}><Pencil className="h-4 w-4 text-white/50" /> Edit model</button>
      </div> : <form className="grid gap-2" onSubmit={(event) => {
        event.preventDefault();
        if (newName && newName !== model.display_name) void save(() => mediaModelsApi.rename(model.id, newName), `Renamed to ${newName}.`, "Couldn't rename the model");
      }}>
        <label className="grid gap-1 text-caption text-white/55">Name
          <Input autoFocus value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
        </label>
        <p className="text-caption text-white/45 [overflow-wrap:anywhere]">{mediaCompany(model.provider)} calls it {model.model_id}.</p>
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="secondary" className="min-h-11" disabled={busy} onClick={() => setName(null)}>Cancel</Button>
          <Button type="submit" variant="primary" className="min-h-11" loading={busy} disabled={!newName || newName === model.display_name}>Save name</Button>
        </div>
      </form>}
      <div className="border-t border-white/[0.08] pt-3">
        <p className="text-caption leading-relaxed text-white/55">{isDefault
          ? `This is the default for ${words.many}. Pick another default before removing it.`
          : local ? "Installed on this computer. Remove it in Studio → Video."
            : `Remove ${model.display_name} from your library? ${model.kind === "image" ? "Pictures" : "Videos"} you already made stay in Studio.`}</p>
        {local ? null : <button type="button" disabled={isDefault || busy}
          onClick={() => void save(() => mediaModelsApi.remove(model.id), `${model.display_name} removed.`, "Couldn't remove the model")}
          className="mt-2.5 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-red-400/30 bg-red-500/10 px-3 text-body text-red-100 hover:bg-red-500/20 disabled:cursor-not-allowed disabled:opacity-40">
          <Trash2 className="h-4 w-4" /> Remove model
        </button>}
      </div>
    </div>
  </DialogFrame>;
}
