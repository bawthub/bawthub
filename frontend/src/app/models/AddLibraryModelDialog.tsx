"use client";

import { useQueryClient } from "@tanstack/react-query";
import { Clapperboard, Image as ImageIcon, MessageSquare } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { notify } from "@/lib/notifications/notify";
import { SegmentedControl } from "@/lib/ui/SegmentedControl";
import { adaptersForVendor } from "@/app/providers/useProviders";
import { AddMediaModelDialog } from "./AddMediaModelDialog";
import { AddModelDialog, type SuggestedModel } from "./AddModelDialog";
import { isRouteEligible } from "./addModelRoutes";
import type { MediaKind, MediaModel } from "./mediaModels";
import { providerDisplayName } from "./modelProviders";

export type ModelKind = "chat" | MediaKind;

const KINDS = [
  { key: "chat", label: "Chat", icon: <MessageSquare className="h-4 w-4" /> },
  { key: "image", label: "Pictures", icon: <ImageIcon className="h-4 w-4" /> },
  { key: "video", label: "Video", icon: <Clapperboard className="h-4 w-4" /> },
] as const;

/** Each kind is its own form, so a switch brings the focus along to the new one. */
function KindPicker({ value, focused, onChange }: { value: ModelKind; focused: boolean; onChange: (kind: ModelKind) => void }) {
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focused) holder.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
    // Only as the form opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return <div ref={holder}><SegmentedControl label="What the model is for" items={KINDS} value={value} onChange={onChange} fill size="lg" /></div>;
}

/** What "Add model" opens with. An access key adds a chat model to exactly that account. */
export interface AddModelStart {
  kind: ModelKind;
  provider?: string;
  accessKey?: string;
  accessLabel?: string;
  model?: SuggestedModel;
}

/** "Add model" for the model library: a chat, picture or video model. Mount it to open it. */
export function AddLibraryModelDialog({ start, onClose, onChooseBots, onMediaAdded, onSetUp }: {
  start: AddModelStart;
  onClose: () => void;
  /** Goes to where a bot is given the chat model just added, for a page that has it. */
  onChooseBots?: () => void;
  /** The picture or video model just added. */
  onMediaAdded?: (model: MediaModel) => void;
  /** Shows where a provider's key goes, for a page that has it. */
  onSetUp?: (vendor: string) => void;
}) {
  const client = useQueryClient();
  const [kind, setKind] = useState(start.kind);
  const [switched, setSwitched] = useState(false);
  const kinds = <KindPicker key={kind} value={kind} focused={switched} onChange={(next) => { setSwitched(true); setKind(next); }} />;
  if (kind !== "chat") return <AddMediaModelDialog key={kind} kind={kind} kinds={kinds} onClose={onClose} onAdded={onMediaAdded} onSetUp={onSetUp} />;
  return <AddModelDialog open onClose={onClose} kinds={kinds}
    suggestedProvider={start.provider} suggestedAccessKey={start.accessKey} suggestedModel={start.model}
    lockAccess={Boolean(start.accessKey)} lockedAccessLabel={start.accessLabel}
    onAdded={async (_alias, _endpoint, { name, access }) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["model-catalog"] }),
        client.invalidateQueries({ queryKey: ["models"] }),
      ]);
      if (isRouteEligible(access)) notify.success(`${name} added.`, onChooseBots ? { action: { label: "Choose who uses it", onClick: onChooseBots } } : undefined);
      else if (access.eligibility?.state === "unconfigured" && adaptersForVendor(access.vendor).length) notify.warning(`${name} added. Connect to ${providerDisplayName(access.vendor)} to use it.`);
      else notify.warning(`${name} added. Its connection isn't ready yet.`);
    }} />;
}
