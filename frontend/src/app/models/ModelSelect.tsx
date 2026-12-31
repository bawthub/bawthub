"use client";

import clsx from "clsx";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";

import type { ModelEndpoint } from "@/lib/api-types";
import type { ModelProvider } from "@/lib/agentHarness";
import type { ModelRecord } from "@/lib/useModels";

import { endpointTriggerParts } from "./EndpointPickerList";
import { ModelPickerModal } from "./ModelPickerModal";
import { shownProvider } from "./modelGrouping";
import { ProviderIcon } from "./modelProviders";

export interface ModelTriggerContext {
  /** Display text: the alias, or the endpoint's model name. */
  value: string;
  provider: ModelProvider | null;
  /** Endpoint mode: the route label ("Anthropic · Subscription"). */
  route?: string | null;
  open: boolean;
}

interface ModelSelectCommonProps {
  /** Prepend a "None" option (bot editor wants it; chat picker does not). */
  includeNone?: boolean;
  /** What picking none means here ("Use utility model"); shown on the trigger too. */
  noneLabel?: string;
  size?: "sm" | "md";
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
  placeholder?: string;
  /** Optional note shown in the picker's footer (e.g. the chat "next message"
   *  hint). Kept in the modal so the trigger stays compact. */
  footerNote?: ReactNode;
  /** When set, the picker shows a "+ Add model" footer action that closes the
   *  picker and invokes this (the caller opens its own AddModelDialog). */
  onAddModel?: () => void;
  /** Replace the default field trigger — the caller owns the chrome. Wrapped in
   *  a button that opens the picker. Use for compact settings-row chips. */
  renderTrigger?: (ctx: ModelTriggerContext) => ReactNode;
}

export interface AliasModelSelectProps extends ModelSelectCommonProps {
  mode?: "alias";
  /** Selected model id (a catalog alias, e.g. "claude-opus-4-7"). */
  value: string;
  onChange: (id: string) => void;
  /** Raw catalog from useModels(). Undefined while loading → empty picker. */
  models: ModelRecord[] | undefined;
  /** The bot's agent_backend — filters + labels the list. Null/"" = chat bot. */
  agentBackend?: string | null;
  /** Routing chooses the backend after the model; show the full supplied catalog. */
  allBackends?: boolean;
}

export interface EndpointModelSelectProps extends ModelSelectCommonProps {
  mode: "endpoint";
  /** Selected endpoint id (a model on one route). */
  value: number | null;
  onChange: (endpoint: ModelEndpoint | null) => void;
  /** The runtime's endpoints (useModelEndpoints). Undefined while loading. */
  endpoints: ModelEndpoint[] | undefined;
  loading?: boolean;
  error?: string | null;
  /** Picker header line naming the runtime. */
  subtitle?: string;
  /** What a pick leads to, shown in full above the list. */
  headerNote?: string;
  /** The account an access path uses, when it has a name; shown beside the picked model instead of its route. */
  accountOf?: (accessPathKey: string) => string | undefined;
  /** Label for a saved endpoint missing from `endpoints` (e.g. the bot's default_model). */
  currentLabel?: string | null;
  /** Report picking the model that is already set too, where that confirms it. */
  confirmsCurrent?: boolean;
}

export type ModelSelectProps = AliasModelSelectProps | EndpointModelSelectProps;

const SIZE = {
  sm: { pad: "px-2 py-1 text-caption", chevron: "h-3 w-3", gap: "gap-1.5", icon: 14 },
  md: { pad: "px-3 py-2 text-body", chevron: "h-3.5 w-3.5", gap: "gap-2", icon: 16 },
} as const;

function triggerParts(props: ModelSelectProps): { text: string; provider: ModelProvider | null; route: string | null } {
  if (props.mode === "endpoint") {
    const selected = props.value === null ? undefined : props.endpoints?.find((e) => e.id === props.value);
    if (selected) {
      const parts = endpointTriggerParts(selected);
      return { text: parts.name, provider: parts.provider, route: props.accountOf?.(selected.access_path_key) ?? parts.route };
    }
    return { text: props.value === null ? props.noneLabel ?? "" : props.currentLabel ?? "", provider: null, route: null };
  }
  const selected = props.value ? (props.models ?? []).find((m) => m.id === props.value) : undefined;
  return { text: props.value || (props.noneLabel ?? ""), provider: selected ? shownProvider(selected) : null, route: null };
}

/**
 * The one model picker. A trigger that opens a full glass picker overlay
 * (bottom-sheet on mobile, centered dialog on desktop). Alias mode picks a
 * catalog alias; endpoint mode picks a bot's model on a specific route and
 * shows each route's eligibility. The default trigger is a form field (bot
 * editor); pass `renderTrigger` for a compact chip (chat settings row).
 *
 * The affordance is a right chevron, not a down caret: this opens a modal, it
 * does not expand an inline dropdown.
 */
export function ModelSelect(props: ModelSelectProps) {
  const {
    size = "md",
    disabled = false,
    className,
    triggerClassName,
    placeholder = "Select model…",
    renderTrigger,
  } = props;
  const [open, setOpen] = useState(false);
  const s = SIZE[size];
  const { text, provider, route } = triggerParts(props);

  const trigger = renderTrigger ? (
    <button
      type="button"
      disabled={disabled}
      onClick={() => setOpen(true)}
      aria-haspopup="dialog"
      aria-expanded={open}
      className={clsx(
        "cursor-pointer focus:outline-none disabled:cursor-not-allowed disabled:opacity-40",
        triggerClassName,
      )}
    >
      {renderTrigger({ value: text, provider, route, open })}
    </button>
  ) : (
    <button
      type="button"
      disabled={disabled}
      onClick={() => setOpen(true)}
      aria-haspopup="dialog"
      aria-expanded={open}
      className={clsx(
        "inline-flex w-full items-center justify-between rounded-[var(--radius-md)] border",
        "border-[var(--border-default)] bg-[var(--surface-0)] text-white transition-all duration-150",
        "hover:border-white/20 focus:border-[var(--focus-border)] focus:outline-none focus:ring-2 focus:ring-[var(--focus-ring)]",
        "disabled:cursor-not-allowed disabled:opacity-40",
        "touch-target",
        s.pad,
        s.gap,
        triggerClassName,
      )}
    >
      {provider && <ProviderIcon provider={provider} size={s.icon} />}
      <span
        className={clsx(
          "min-w-0 flex-1 truncate text-left",
          !text && "text-[var(--text-muted)]",
        )}
      >
        {text || placeholder}
        {route ? <span className="ml-1.5 text-[var(--text-secondary)]">· {route}</span> : null}
      </span>
      <ChevronRight className={clsx("shrink-0 text-[var(--text-muted)]", s.chevron)} />
    </button>
  );

  const common = {
    open,
    onClose: () => setOpen(false),
    includeNone: props.includeNone,
    noneLabel: props.noneLabel,
    footerNote: props.footerNote,
    onAddModel: props.onAddModel,
  };

  return (
    <div className={className}>
      {trigger}
      {props.mode === "endpoint" ? (
        <ModelPickerModal
          {...common}
          mode="endpoint"
          value={props.value}
          onChange={props.onChange}
          endpoints={props.endpoints}
          loading={props.loading}
          error={props.error}
          subtitle={props.subtitle}
          headerNote={props.headerNote}
          confirmsCurrent={props.confirmsCurrent}
          currentLabel={props.currentLabel}
        />
      ) : (
        <ModelPickerModal
          {...common}
          value={props.value}
          onChange={props.onChange}
          models={props.models}
          agentBackend={props.agentBackend}
          allBackends={props.allBackends}
        />
      )}
    </div>
  );
}
