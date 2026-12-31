import { isGgufRoute } from "./modelCatalogCombined";
import { Plus, X } from "lucide-react";
import { Button, Input, PopupShell, Select, Textarea, Notice } from "@/lib/ui";
import { oneRoutePerServer } from "@/app/models/addModelRoutes";
import { oneOllamaRoute } from "@/app/models/endpointOptions";
import { accessPathQualifier, providerDisplayName } from "@/app/models/modelProviders";
import { isLocalAccess } from "@/app/models/modelProviders";
import ProviderAccountsPanel from "@/app/providers/ProviderAccounts";
import { adaptersForVendor } from "@/app/providers/useProviders";
import { type CatalogModel, type ModelAccessPath, type ModelEndpoint } from "@/app/tools/api";
import { accessKeyFor, withCurrentOption, AUTH_OPTIONS, ENGINE_OPTIONS, PROVIDER_OPTIONS, PROTOCOL_OPTIONS, TOOL_SUPPORT_OPTIONS, EMPTY_ACCESS, EMPTY_COMBINED, EMPTY_ENDPOINT, EMPTY_MODEL } from "./modelCatalogForms";

export function SetupSheet({ error, providerKey, value, onChange, onSave, onClose, saving, models, accessPaths }: { error?: string; providerKey: string | null; value: typeof EMPTY_ENDPOINT; onChange: (v: typeof EMPTY_ENDPOINT) => void; onSave: () => void; onClose: () => void; saving: boolean; models: CatalogModel[]; accessPaths: ModelAccessPath[] }) {
  const model = models.find((item) => item.key === value.model_key);
  const matchingAccess = oneRoutePerServer(accessPaths.filter((access) => !providerKey || access.vendor === providerKey), value.access_key);
  // Shared shell: full screen with safe areas on phones, right-side drawer on desktop.
  // z-popup keeps the previous layer, below shared notifications and Select menus.
  return <PopupShell label="Model settings" onClose={onClose} closeDisabled={saving} presentation="drawer" overlayClassName="bg-black/65 backdrop-blur-sm" panelClassName="bg-slate-950 sm:w-[28rem]">
    <div className="shrink-0 border-b border-white/[0.06] p-4 sm:p-6 sm:pb-4">
      <div className="flex items-start gap-3"><div className="min-w-0 flex-1"><p className="text-caption font-semibold uppercase tracking-[.16em] text-emerald-300/70">{providerKey ? providerDisplayName(providerKey) : "Model"}</p><h2 className="mt-1 truncate text-subtitle font-semibold text-[var(--text-primary)]">{model?.display_name || "Set up a model"}</h2><p className="mt-1 text-caption text-[var(--text-muted)]">Choose how BawtHub should reach this model.</p></div><Button variant="icon" onClick={onClose} disabled={saving} aria-label="Close"><X className="h-4 w-4" /></Button></div>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:px-6">
      <ValidationError message={error} />
      <div className="space-y-4"><Field label="Model"><Select value={value.model_key} onChange={(model_key) => onChange({ ...value, model_key, access_key: "" })} disabled={Boolean(value.endpoint_id)} options={models.map((item) => ({ value: item.key, label: `${providerDisplayName(item.vendor)} · ${item.display_name || item.key}` }))} /></Field><Field label="Provider setup"><Select value={value.access_key} onChange={(access_key) => onChange({ ...value, access_key })} disabled={Boolean(value.endpoint_id)} options={matchingAccess.map((access) => ({ value: access.key, label: accessPathQualifier(access) }))} /></Field><Field label="Provider model name"><Input value={value.upstream_model_id} onChange={(event) => onChange({ ...value, upstream_model_id: event.target.value })} placeholder="Usually filled in automatically" /></Field><details className="rounded-xl border border-white/[0.08] bg-black/10 p-3"><summary className="cursor-pointer text-caption font-medium text-[var(--text-secondary)]">Advanced overrides</summary><div className="mt-4 space-y-3"><div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Field label="Context window"><Input type="number" value={value.context_window_override} onChange={(event) => onChange({ ...value, context_window_override: event.target.value })} /></Field><Field label="Tool support"><Select value={value.tool_support_override} onChange={(tool_support_override) => onChange({ ...value, tool_support_override })} options={TOOL_SUPPORT_OPTIONS} /></Field></div><Field label="Serving config"><Textarea className="font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace]" minRows={4} value={value.serving_config} onChange={(event) => onChange({ ...value, serving_config: event.target.value })} /></Field><Field label="Pricing"><Textarea className="font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace]" minRows={3} value={value.pricing} onChange={(event) => onChange({ ...value, pricing: event.target.value })} /></Field></div></details></div>
    </div>
    <div className="flex shrink-0 gap-2 border-t border-white/[0.06] p-4 sm:px-6"><Button className="flex-1" variant="secondary" onClick={onClose} disabled={saving}>Cancel</Button><Button className="flex-[2]" variant="primary" onClick={onSave} loading={saving}>Save settings</Button></div>
  </PopupShell>;
}

export function ValidationError({ message }: { message?: string }) {
  return message ? <Notice tone="error" size="sm" className="mb-3">{message}</Notice> : null;
}
function EditorShell({ title, onSave, saving, children }: { title: string; onSave: () => void; saving: boolean; children: React.ReactNode }) { return <div><div className="mb-3 flex items-center gap-2"><Plus className="h-4 w-4 text-emerald-300" /><h3 className="text-body font-semibold text-[var(--text-primary)]">{title}</h3></div><div className="space-y-3">{children}</div><Button className="mt-4 w-full" variant="primary" onClick={onSave} loading={saving}>Save</Button></div>; }
function Field({ label, children }: { label: string; children: React.ReactNode }) { return <label className="grid gap-1 text-caption uppercase tracking-[0.12em] text-[var(--text-muted)]">{label}{children}</label>; }
function CompactThresholdField({ value, onChange }: { value: string; onChange: (value: string) => void }) { return <Field label="Compact size"><Input type="number" value={value} onChange={(event) => onChange(event.target.value)} placeholder="Global default" /></Field>; }
/** Input tokens at which the provider bills its long-context rate (can reprice the whole request); only drives a usage warning. */
function PricingThresholdField({ value, onChange }: { value: string; onChange: (value: string) => void }) { return <Field label="Long-context price from (tokens)"><Input type="number" value={value} onChange={(event) => onChange(event.target.value)} placeholder="200,000 (0 = off)" /></Field>; }
function ReadOnlyValue({ label, value }: { label: string; value: string }) { return <div><p className="text-caption uppercase tracking-[0.12em] text-[var(--text-muted)]">{label}</p><code className="mt-1 block truncate rounded-lg border border-white/[0.07] bg-black/15 px-2.5 py-2 text-caption text-white/45">{value}</code></div>; }
export function CombinedModelEditor({ value, onChange, onSave, saving, routes }: { value: typeof EMPTY_COMBINED; onChange: (value: typeof EMPTY_COMBINED) => void; onSave: () => void; saving: boolean; routes: ModelEndpoint[] }) {
  const isLocal = routes.some((route) => isLocalAccess({ key: route.access_path_key, engine_kind: route.engine_kind }));
  const connections = oneOllamaRoute(routes).length;
  const supportsDirectTools = routes.some((route) => route.protocol === "chat-completions");
  return <div className="space-y-4">
    {connections > 1 ? <p className="rounded-lg border border-white/[0.07] bg-white/[0.025] px-2.5 py-2 text-caption text-white/40">Changes apply to all {connections} {providerDisplayName(value.vendor)} runtimes for this model.</p> : null}
    <Field label="Display name"><Input value={value.display_name} onChange={(event) => onChange({ ...value, display_name: event.target.value })} /></Field>
    <Field label="Description"><Textarea autoGrow minRows={2} value={value.description} onChange={(event) => onChange({ ...value, description: event.target.value })} /></Field>
    {routes.length ? <div className="border-t border-white/[0.08] pt-4">
      <p className="mb-3 text-caption font-medium uppercase tracking-[0.14em] text-white/30">Runtime</p>
      <div className="space-y-3">
        {routes.some(isGgufRoute) ? <div className="grid gap-3"><Field label="Hugging Face repo"><Input value={value.repo_id} onChange={(event) => onChange({ ...value, repo_id: event.target.value })} /></Field><Field label="GGUF filename"><Input value={value.filename} onChange={(event) => onChange({ ...value, filename: event.target.value })} /></Field></div> : <Field label="Provider model ID"><Input value={value.upstream_model_id} onChange={(event) => onChange({ ...value, upstream_model_id: event.target.value })} /></Field>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label="Context window"><Input type="number" value={value.context_window} onChange={(event) => onChange({ ...value, context_window: event.target.value })} placeholder="Provider default" /></Field>
          <CompactThresholdField value={value.compact_threshold} onChange={(compact_threshold) => onChange({ ...value, compact_threshold })} />
          <PricingThresholdField value={value.pricing_threshold} onChange={(pricing_threshold) => onChange({ ...value, pricing_threshold })} />
        </div>
        {supportsDirectTools ? <Field label="Tool calling"><Select value={value.tool_support} onChange={(tool_support) => onChange({ ...value, tool_support })} options={TOOL_SUPPORT_OPTIONS} /></Field> : null}
      </div>
    </div> : null}
    {routes.length && !isLocal ? <details className="rounded-lg border border-white/[0.07] bg-white/[0.02] p-2.5"><summary className="cursor-pointer text-caption text-white/40">Pricing for cost estimates</summary><div className="mt-3 grid grid-cols-2 gap-2"><Field label="Input / 1M"><Input inputMode="decimal" value={value.price_in} onChange={(event) => onChange({ ...value, price_in: event.target.value })} /></Field><Field label="Output / 1M"><Input inputMode="decimal" value={value.price_out} onChange={(event) => onChange({ ...value, price_out: event.target.value })} /></Field><Field label="Cache read / 1M"><Input inputMode="decimal" value={value.price_cache_read} onChange={(event) => onChange({ ...value, price_cache_read: event.target.value })} /></Field><Field label="Cache write / 1M"><Input inputMode="decimal" value={value.price_cache_write} onChange={(event) => onChange({ ...value, price_cache_write: event.target.value })} /></Field></div></details> : null}
    <Button className="w-full" variant="primary" onClick={onSave} loading={saving}>Save changes</Button>
  </div>;
}
export function ModelEditor({ value, onChange, onSave, saving }: { value: typeof EMPTY_MODEL; onChange: (v: typeof EMPTY_MODEL) => void; onSave: () => void; saving: boolean }) { return <EditorShell title={value.key ? `Edit ${value.display_name || value.key}` : "Add model"} onSave={onSave} saving={saving}>{value.key ? <ReadOnlyValue label="Catalog ID" value={value.key} /> : null}<div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Field label="Provider"><Select value={value.vendor} onChange={(vendor) => onChange({ ...value, vendor })} options={withCurrentOption(PROVIDER_OPTIONS, value.vendor)} /></Field><Field label="Context window"><Input type="number" value={value.default_context_window} onChange={(event) => onChange({ ...value, default_context_window: event.target.value })} placeholder="Provider default" /></Field><CompactThresholdField value={value.compact_threshold} onChange={(compact_threshold) => onChange({ ...value, compact_threshold })} /><PricingThresholdField value={value.pricing_threshold} onChange={(pricing_threshold) => onChange({ ...value, pricing_threshold })} /></div><Field label="Display name"><Input value={value.display_name} onChange={(event) => onChange({ ...value, display_name: event.target.value })} /></Field><Field label="Tool support"><Select value={value.default_tool_support} onChange={(default_tool_support) => onChange({ ...value, default_tool_support })} options={TOOL_SUPPORT_OPTIONS} /></Field><Field label="Description"><Textarea autoGrow minRows={2} value={value.description} onChange={(event) => onChange({ ...value, description: event.target.value })} /></Field></EditorShell>; }
export function AccessEditor({ value, onChange, onSave, saving }: { value: typeof EMPTY_ACCESS; onChange: (v: typeof EMPTY_ACCESS) => void; onSave: () => void; saving: boolean }) {
  const recordKey = value.key || accessKeyFor(value);
  return <EditorShell title={value.key ? `Edit ${providerDisplayName(value.vendor)} setup` : "Add provider setup"} onSave={onSave} saving={saving}>
    <ReadOnlyValue label="Setup ID" value={recordKey || "Generated after choosing options"} />
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Field label="Provider"><Select value={value.vendor} onChange={(vendor) => onChange({ ...value, vendor })} options={withCurrentOption(PROVIDER_OPTIONS, value.vendor)} /></Field><Field label="Use with"><Select<ModelAccessPath["protocol"]> value={value.protocol} onChange={(protocol) => onChange({ ...value, protocol })} options={PROTOCOL_OPTIONS} /></Field></div>
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2"><Field label="Authentication"><Select value={value.auth_mechanism} onChange={(auth_mechanism) => onChange({ ...value, auth_mechanism })} options={withCurrentOption(AUTH_OPTIONS, value.auth_mechanism)} /></Field><Field label="Runtime"><Select value={value.engine_kind} onChange={(engine_kind) => onChange({ ...value, engine_kind })} options={withCurrentOption(ENGINE_OPTIONS, value.engine_kind)} /></Field></div>
    <Field label="Provider URL"><Input value={value.base_url} onChange={(event) => onChange({ ...value, base_url: event.target.value })} placeholder="Use the provider default" /></Field>
    <details className="rounded-xl border border-white/[0.08] bg-black/10 p-3">
      <summary className="min-h-11 cursor-pointer py-3 text-caption font-medium text-[var(--text-secondary)]">Advanced provider instructions</summary>
      <div className="space-y-2 pb-1 pt-2">
        <Field label="Claude Code system message"><Textarea autoGrow minRows={5} value={value.claude_proxy_system_prompt} onChange={(event) => onChange({ ...value, claude_proxy_system_prompt: event.target.value })} placeholder="Instructions required when this provider runs through Claude Code" /></Field>
        <p className="text-caption leading-relaxed text-white/50">Applies to every model using this provider setup through Claude Code proxy. Native Codex is unaffected.</p>
      </div>
    </details>
    {adaptersForVendor(value.vendor).length > 0 ? <div className="pt-1"><p className="mb-2 text-caption uppercase tracking-[0.12em] text-[var(--text-muted)]">Account connection</p><ProviderAccountsPanel vendor={value.vendor} /></div> : null}
  </EditorShell>;
}
