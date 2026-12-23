"use client";

import { AlertTriangle, Loader2, RefreshCw, Terminal, Zap } from "lucide-react";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";

import { useSearchParams } from "@/lib/routing";
import { useUrlView } from "@/lib/useUrlView";
import { ViewTabPanel } from "@/lib/ui/ViewTabs";
import type { PageToolbarAction } from "@/lib/ui/PageToolbar";
import { useToolsPageControls } from "@/app/tools/toolsPageControls";
import { useAppStore } from "@/app/useAppStore";
import { previewPolicy } from "./_lib/usePolicyPreview";

import PageHeader from "@/app/(app)/(dashboard)/tools/_components/PageHeader";
import ToolsPageShell from "@/app/(app)/(dashboard)/tools/_components/ToolsPageShell";

import type { GatePolicy } from "../_lib/gatePolicy";
import { buildAuditTimeline } from "./_lib/audit";
import BotAdminAccess from "./_components/BotAdminAccess";
import AuditPanel from "./_components/AuditPanel";
import PageControls from "./_components/PageControls";
import PolicyStatus from "./_components/PolicyStatus";
import OperationEditor, { type Draft } from "./_components/OperationEditor";
import OperationsPanel from "./_components/OperationsPanel";
import ReleasesPanel from "./_components/ReleasesPanel";
import PendingPanel from "./_components/PendingPanel";
import CatalogProposalsPanel from "./_components/CatalogProposalsPanel";
import { usePendingCatalogBatchCount } from "@/app/notifications/catalogProposals";
import RuleEditor from "./_components/RuleEditor";
import RulesPanel from "./_components/RulesPanel";
import RunDialog from "./_components/RunDialog";
import {
  EMPTY_RULE,
  draftToBody,
  draftToPolicy,
  policyToDraft,
  type RuleDraft,
  type RuleScope,
} from "./_lib/ruleDraft";
import { actionDone, actionFailed, resolutionDone } from "./_lib/actionNotices";
import { approvals, dispatchFailure, ops, reloadBridges, rules, useGovernance } from "./_lib/useGovernance";
import { operationBody, type Operation, type Policy } from "./_lib/types";
import { randomUuid } from "@/lib/randomUuid";
import { validateServiceRunTarget } from "@/lib/opsServiceLink";
import { PopupShell } from "@/lib/ui/PopupShell";
import { useChatStore } from "@/app/chat/useChatStore";

const TABS = [
  { key: "pending", label: "Pending" },
  { key: "rules", label: "Rules" },
  { key: "operations", label: "Operations" },
  { key: "releases", label: "Releases" },
  { key: "audit", label: "Audit" },
] as const;

type TabKey = (typeof TABS)[number]["key"];
const TAB_KEYS = TABS.map((t) => t.key);
/** Deep-link params that belong to the Operations view; dropped when switching away. */
const OPERATIONS_LINK_PARAMS = ["operation", "service", "action", "args", "job"] as const;

const EMPTY_OPERATION: Draft = {
  slug: "",
  title: "",
  description: "",
  enabled: false,
  executor_kind: "docker",
  target_host: "",
  command_script: "",
  args_schema_json: '{\n  "type": "object",\n  "additionalProperties": false,\n  "properties": {}\n}',
  args_defaults_json: "{}",
  timeout_seconds: 120,
  start_delay_seconds: 0,
  max_output_bytes: 65536,
  risk_level: "low",
  category: "restart",
};

/**
 * TASK-859 — the single governance admin.
 *
 * Previously two pages: one owned the rules and the approval queue, the other
 * owned the operations catalog. They are one system — a rule decides whether a
 * call (shell or catalogued) asks first, and both produce audit rows — so they
 * are one page with four views over the same loaded state. The old routes
 * redirect here.
 */
function GovernancePage() {
  const params = useSearchParams();
  const state = useGovernance();
  const selectedUser = useAppStore((s) => s.selectedUser);
  const { policies, pending, history, operations, jobs, loading, error, reload } = state;

  const [tab, setTab] = useUrlView<TabKey>("tab", TAB_KEYS, "pending", { clear: OPERATIONS_LINK_PARAMS });
  const [releasesToolbar, setReleasesToolbar] = useState<PageToolbarAction[]>([]);

  // Counts presses of Refresh, for panels that live events must not reload.
  const [refreshPresses, setRefreshPresses] = useState(0);

  // Events (and app:resync) keep this page current while the stream is up, so
  // its data is only stale while the stream is down (TASK-1184).
  const streamUp = useChatStore((s) => s.sseStatus === "connected");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  const [rule, setRule] = useState<RuleDraft | null>(null);
  const [ruleIsNew, setRuleIsNew] = useState(false);
  const [ruleSaveError, setRuleSaveError] = useState<string | null>(null);
  const [operation, setOperation] = useState<Draft | null>(null);
  // The row as loaded, so an edit PATCHes only the fields that changed.
  const [operationOriginal, setOperationOriginal] = useState<Operation | null>(null);
  const [operationIsNew, setOperationIsNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState<Operation | null>(null);
  const [runPrefill, setRunPrefill] = useState<Record<string, unknown> | undefined>(undefined);
  const [runBusy, setRunBusy] = useState(false);
  const [runError, setRunError] = useState<{ message: string; canRetry: boolean } | null>(null);
  const runLock = useRef(false);
  const attemptedServiceLink = useRef<string | null>(null);
  const linkedOperation = params.get("operation");
  const linkedService = params.get("service");
  const linkedAction = params.get("action");
  const linkedArgs = params.get("args");
  useEffect(() => {
    if (tab !== "operations" || loading || !linkedOperation || !linkedService || !linkedAction || !linkedArgs) return;
    const key = JSON.stringify([linkedOperation, linkedService, linkedAction, linkedArgs]);
    if (attemptedServiceLink.current === key) return;
    attemptedServiceLink.current = key;
    let active = true;
    const open = async () => {
      try {
        if (key.length > 1024) throw new Error("Service action link is too long");
        const listed = operations.find((item) => item.slug === linkedOperation && item.enabled);
        if (!listed) throw new Error("Operation is no longer available");
        const args: unknown = JSON.parse(linkedArgs);
        const full = await ops.get(listed.slug);
        const spec: unknown = JSON.parse(full.command_script || "");
        const action = spec && typeof spec === "object" && "action" in spec ? (spec as { action: unknown }).action : null;
        if (action !== linkedAction || !validateServiceRunTarget(full, linkedService, args)) {
          throw new Error("Service target or operation changed. Open the catalog to review it again.");
        }
        if (!active) return;
        setRunPrefill(args);
        setRunError(null);
        setRunning(full);
      } catch (cause) {
        if (active) actionFailed(cause, "Service action unavailable");
      }
    };
    void open();
    return () => { active = false; };
  }, [tab, loading, linkedOperation, linkedService, linkedAction, linkedArgs, operations]);
  const resolutionLocks = useRef(new Set<string>());
  const [resolvingIds, setResolvingIds] = useState<string[]>([]);
  const operationLoadSequence = useRef(0);
  const [deleteRule, setDeleteRule] = useState<RuleDraft | null>(null);
  const [deleteOperation, setDeleteOperation] = useState<Operation | null>(null);

  const slugs = useMemo(() => operations.map((o) => o.slug), [operations]);
  // Merged here rather than inside the panel so the tab badge counts the same
  // events the panel lists — a job that absorbs its approval is ONE event.
  const timeline = useMemo(() => buildAuditTimeline(history, jobs, state.decisions), [history, jobs, state.decisions]);
  const gatePolicies = policies as unknown as GatePolicy[];

  // ---- rules ----
  const openRule = (policy: Policy) => {
    setRuleSaveError(null);
    setRule(policyToDraft(policy as unknown as GatePolicy & Policy));
    setRuleIsNew(false);
    setTab("rules");
  };
  const newRule = (scope: RuleScope) => {
    setRuleSaveError(null);
    setRule({
      ...EMPTY_RULE,
      scope,
      tool_name: scope === "operation" ? "ops_run" : "Bash",
      matcher_type: scope === "operation" ? "always" : "regex",
      order: nextOrder(policies),
    });
    setRuleIsNew(true);
  };

  const saveRule = async () => {
    if (!rule) return;
    setRuleSaveError(null);
    setSaving(true);
    try {
      const body = draftToBody(rule, slugs);
      // Server validates Python regex for the complete candidate bundle,
      // including disabled/nonmatching rows. A failed preview blocks the save.
      await previewPolicy({ backend: rule.backend_scope === "*" ? "claude-code" : rule.backend_scope, tool_name: String(body.tool_name), tool_input: {}, policies: [...gatePolicies.filter((p) => p.id !== rule.id), draftToPolicy(rule, slugs)] });
      if (ruleIsNew || !rule.id) await rules.create(body);
      else await rules.update(rule.id, body);
      await reloadBridges();
      actionDone(ruleIsNew ? "Rule created" : "Rule updated");
      setRule(null);
      await reload();
    } catch (e) {
      setRuleSaveError(e instanceof Error ? e.message : "Save failed");
      actionFailed(e, "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const toggleRule = async (p: Policy) => {
    try {
      await rules.update(p.id, { enabled: !p.enabled });
      await reloadBridges();
      await reload();
    } catch (e) {
      actionFailed(e, "Toggle failed");
    }
  };

  const confirmDeleteRule = async () => {
    if (!deleteRule?.id) return;
    try {
      await rules.remove(deleteRule.id);
      await reloadBridges();
      actionDone("Rule deleted");
      setDeleteRule(null);
      setRule(null);
      await reload();
    } catch (e) {
      actionFailed(e, "Delete failed");
    }
  };

  const seedRules = async () => {
    try {
      const r = await rules.seed();
      await reloadBridges();
      actionDone(r.seeded ? `Seeded ${r.seeded} default rules` : "Defaults already present");
      await reload();
    } catch (e) {
      actionFailed(e, "Seed failed");
    }
  };

  // ---- operations ----
  const openOperation = async (op: Operation) => {
    const sequence = ++operationLoadSequence.current;
    try {
      // The list endpoint omits command_script; fetch the full row so an edit
      // can never save an empty script over a real one.
      const full = await ops.get(op.slug);
      if (sequence !== operationLoadSequence.current) return;
      setOperation({ ...full });
      setOperationOriginal(full);
      setOperationIsNew(false);
    } catch (e) {
      actionFailed(e, "Failed to load operation");
    }
  };

  const saveOperation = async () => {
    if (!operation) return;
    setSaving(true);
    try {
      if (operationIsNew) {
        await ops.create(operationBody(operation));
        actionDone(`Created ${operation.slug}`);
      } else {
        const body = operationBody(operation, operationOriginal);
        if (Object.keys(body).length) await ops.update(operation.slug, body);
        actionDone(Object.keys(body).length ? `Saved ${operation.slug}` : `No changes to ${operation.slug}`);
      }
      setOperation(null);
      await reload();
    } catch (e) {
      actionFailed(e, "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const toggleOperation = async (op: Operation) => {
    try {
      await ops.setEnabled(op.slug, !op.enabled);
      actionDone(`${op.slug} ${op.enabled ? "disabled" : "enabled"}`);
      await reload();
    } catch (e) {
      actionFailed(e, "Toggle failed");
    }
  };

  const confirmDeleteOperation = async () => {
    if (!deleteOperation) return;
    try {
      await ops.softDelete(deleteOperation.slug);
      actionDone(`${deleteOperation.slug} removed`);
      setDeleteOperation(null);
      await reload();
    } catch (e) {
      actionFailed(e, "Delete failed");
    }
  };

  const seedOperations = async () => {
    try {
      const res = await ops.seed();
      actionDone(`Seeded ${res.total_inserted} operation(s)`);
      await reload();
    } catch (e) {
      actionFailed(e, "Seed failed");
    }
  };

  const runOperation = async (args: Record<string, unknown>) => {
    if (!running || runLock.current) return;
    setRunError(null);
    const invocationKey = randomUuid();
    runLock.current = true;
    setRunBusy(true);
    try {
      await ops.dispatch(running.slug, args, invocationKey);
      // The ops banner and job ledger report this job from here on; a local
      // "started" notice would be a second Events entry for the same job.
      window.dispatchEvent(new Event("ops-jobs:refresh"));
      setRunning(null);
      await reload();
    } catch (e) {
      setRunError(dispatchFailure(e));
      actionFailed(e, "Dispatch failed");
    } finally {
      runLock.current = false;
      setRunBusy(false);
    }
  };

  // ---- approvals ----
  const resolve = async (req: Parameters<typeof approvals.resolve>[0], decision: "approve" | "deny" | "cancel") => {
    if (resolutionLocks.current.has(req.id)) return;
    resolutionLocks.current.add(req.id);
    setResolvingIds([...resolutionLocks.current]);
    try {
      if (!selectedUser) throw new Error("Select an operator user before resolving.");
      const result = await approvals.resolve(req, decision, selectedUser);
      resolutionDone(result);
    } catch (e) {
      actionFailed(e, "Resolve failed");
    } finally {
      await reload();
      resolutionLocks.current.delete(req.id);
      setResolvingIds([...resolutionLocks.current]);
    }
  };

  // Catalog edit batches wait on the user too; each batch counts once (TASK-2713).
  const catalogCount = usePendingCatalogBatchCount();
  const tabCounts: Record<TabKey, number | null> = {
    pending: pending.length + catalogCount, rules: policies.length, operations: operations.length,
    releases: null, audit: timeline.length,
  };
  const toolbarActions: PageToolbarAction[] = tab === "releases" ? releasesToolbar : [{
    label: "Refresh", Icon: RefreshCw, onClick: () => { setRefreshPresses((n) => n + 1); void reload(); }, disabled: loading, busy: loading,
  }];
  // Views and actions sit in the page header row under the section bar (TASK-2168).
  useToolsPageControls("/ops/approvals", {
    choices: [{
      label: "Approvals views", view: true, panelIdBase: "approvals-view", value: tab,
      options: TABS.map((t) => ({ value: t.key, label: t.label, count: tabCounts[t.key] })),
      onChange: (next) => { if ((TAB_KEYS as readonly string[]).includes(next)) setTab(next as TabKey); },
    }],
    actions: toolbarActions,
  });

  return (
    <ToolsPageShell
      header={
        <PageHeader
          title="Approvals & Operations"
          description={`${policies.length} rule${policies.length === 1 ? "" : "s"} · ${operations.length} operation${operations.length === 1 ? "" : "s"} · ${state.pages.pending.total != null ? state.pages.pending.total + catalogCount : `${pending.length + catalogCount} loaded`} waiting`}
        />
      }
      sidebar={
        <Sidebar
          refreshPresses={refreshPresses}
          pending={pending.length}
        />
      }
    >
      <ViewTabPanel idBase="approvals-view" value={tab}>
      {tab !== "releases" && <div className="mb-3 text-caption text-white/60">
        <span>{state.refreshedAt ? `Last refreshed ${new Date(state.refreshedAt).toLocaleTimeString()}` : "Not yet refreshed"} · updates live as approvals and ops jobs change</span>
        {(error || (state.refreshedAt && !streamUp)) && <span className="text-amber-300">Stale data — refresh before deciding.</span>}
      </div>}
      {tab === "pending" && <PageControls label="pending requests" info={state.pages.pending} busy={loading} onPage={(d) => state.page("pending", d)} />}
      {tab === "audit" && <>
        {state.decisionError && <p className="text-caption text-amber-300">Policy decisions unavailable: {state.decisionError}. Legacy requests/jobs fallback is partial; automatic allow/deny evaluations are missing.</p>}
        <PageControls label="requests" info={state.pages.history} busy={loading} onPage={(d) => state.page("history", d)} />
        <PageControls label="jobs" info={state.pages.jobs} busy={loading} onPage={(d) => state.page("jobs", d)} />
        <PageControls label="policy decisions" info={state.pages.decisions} busy={loading} onPage={(d) => state.page("decisions", d)} />
      </>}
      {error && tab !== "releases" && (
        <div className="mb-3 rounded-lg border border-red-500/20 bg-red-500/10 px-3 py-2 text-caption text-red-400">
          {error}
        </div>
      )}
      {tab === "releases" ? <ReleasesPanel now={now} stale={!streamUp} onToolbar={setReleasesToolbar} /> : loading && policies.length === 0 && operations.length === 0 ? (
        <div className="flex items-center gap-2 py-8 text-caption text-white/40">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </div>
      ) : (
        <>
          {tab === "pending" && (
            <PendingPanel
              requests={pending}
              resolvingIds={resolvingIds}
              policies={policies}
              now={now}
              onResolve={resolve}
              onEditRule={openRule}
              catalogCount={catalogCount}
              catalog={<CatalogProposalsPanel />}
            />
          )}
          {tab === "rules" && (
            <RulesPanel
              policies={policies}
              loading={loading}
              onNew={newRule}
              onEdit={openRule}
              onToggle={toggleRule}
              onReload={() => void reload()}
              onSeed={() => void seedRules()}
            />
          )}
          {tab === "operations" && (
            <OperationsPanel
              operations={operations}
              jobs={jobs}
              jobId={params.get("job")}
              holds={state.holds}
              holdsError={state.holdsError}
              loading={loading}
              now={now}
              onNew={() => {
                setOperation({ ...EMPTY_OPERATION });
                setOperationOriginal(null);
                setOperationIsNew(true);
              }}
              onEdit={(op) => void openOperation(op)}
              onRun={(op, prefill) => { setRunError(null); setRunPrefill(prefill); setRunning(op); }}
              onToggle={(op) => void toggleOperation(op)}
              onDelete={setDeleteOperation}
              onReload={() => void reload()}
              onSeed={() => void seedOperations()}
            />
          )}
          {tab === "audit" && <AuditPanel timeline={timeline} now={now} />}
        </>
      )}
      </ViewTabPanel>

      {rule && (
        <RuleEditor
          draft={rule}
          saveError={ruleSaveError}
          isNew={ruleIsNew}
          saving={saving}
          policies={gatePolicies}
          operations={operations}
          onChange={setRule}
          onCancel={() => setRule(null)}
          onSave={() => void saveRule()}
          onDelete={() => setDeleteRule(rule)}
        />
      )}

      {operation && (
        <OperationEditor
          draft={operation}
          isNew={operationIsNew}
          saving={saving}
          onChange={setOperation}
          onCancel={() => setOperation(null)}
          onSave={() => void saveOperation()}
        />
      )}

      {running && (
        <RunDialog
          operation={running}
          initialArgs={runPrefill}
          busy={runBusy}
          error={runError?.message}
          blocked={runError ? !runError.canRetry : false}
          onCancel={() => setRunning(null)}
          onRun={(args) => void runOperation(args)}
        />
      )}

      {deleteRule && (
        <ConfirmDialog
          title="Delete this rule?"
          detail={`${deleteRule.tool_name} · ${deleteRule.matcher_type} · ${deleteRule.pattern || "(any)"}`}
          note="Calls it used to gate fall back to whatever rule is next in order — or to the default."
          confirmLabel="Delete"
          onCancel={() => setDeleteRule(null)}
          onConfirm={() => void confirmDeleteRule()}
        />
      )}

      {deleteOperation && (
        <ConfirmDialog
          title="Remove this operation?"
          detail={deleteOperation.slug}
          note="Soft delete — the row is retained so existing job history keeps resolving, but no agent can call it."
          confirmLabel="Remove"
          onCancel={() => setDeleteOperation(null)}
          onConfirm={() => void confirmDeleteOperation()}
        />
      )}
    </ToolsPageShell>
  );
}

/** How the two halves fit together, plus anything currently unowned. */
function Sidebar({ pending, refreshPresses }: { pending: number; refreshPresses: number }) {
  return (
    <div className="space-y-3">
      <div className="rounded-2xl border border-white/10 bg-black/20 p-3">
        <div className="mb-2 text-caption uppercase tracking-wide text-white/35">How this fits together</div>
        <p className="flex items-start gap-1.5 text-caption leading-relaxed text-white/55">
          <Zap className="mt-0.5 h-3 w-3 shrink-0 text-white/35" />
          <span>
            An <span className="text-white/80">operation</span> is <em>what</em> can run — a named script
            you write, stored in the catalog. Agents never send shell; they name a slug and pass args it
            validates. Each operation has its own approval setting.
          </span>
        </p>
        <p className="mt-2 flex items-start gap-1.5 text-caption leading-relaxed text-white/55">
          <Terminal className="mt-0.5 h-3 w-3 shrink-0 text-white/35" />
          <span>
            A <span className="text-white/80">rule</span> is <em>whether a shell command needs your tap</em>.
            Rules cover shell commands from Claude Code bots, not operations — lowest order number first,
            first match wins.
          </span>
        </p>
        <div className="mt-3 space-y-1.5 border-t border-white/[0.06] pt-3">
          <p className="text-caption text-white/60">require_approval asks first; allow proceeds without asking; deny blocks the call. Use the server preview for a concrete tool input. Backend coverage and defaults are reported below, not inferred by the browser.</p>
        </div>
      </div>

      <BotAdminAccess refreshPresses={refreshPresses} />
      <PolicyStatus />
      {pending > 0 && (
        <div className="rounded-2xl border border-amber-400/30 bg-amber-500/[0.06] p-3 text-caption text-amber-300">
          {pending} loaded call{pending === 1 ? " is" : "s are"} awaiting a decision. See Pending pagination for the server total.
        </div>
      )}

    </div>
  );
}

function ConfirmDialog({
  title,
  detail,
  note,
  confirmLabel,
  onCancel,
  onConfirm,
}: {
  title: string;
  detail: string;
  note: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <PopupShell label={title} onClose={onCancel} overlayClassName="bg-black/60 backdrop-blur-sm">
      <div className="min-h-0 overflow-y-auto p-5">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-red-400" />
          <h3 className="text-body font-semibold text-white">{title}</h3>
        </div>
        <p className="mt-2 break-all font-mono text-caption text-white/55">{detail}</p>
        <p className="mt-2 text-caption text-white/40">{note}</p>
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-lg border border-white/10 px-3 py-1.5 text-caption text-white/60 hover:text-white"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="rounded-lg bg-red-600/80 px-3 py-1.5 text-caption font-medium text-white hover:bg-red-600"
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </PopupShell>
  );
}

/** Land a new rule after the existing ones rather than tying an order number. */
function nextOrder(policies: Policy[]): number {
  if (policies.length === 0) return 100;
  const max = Math.max(...policies.map((p) => p.order));
  return max + 5;
}

export default function GovernancePageWrapper() {
  return (
    <Suspense>
      <GovernancePage />
    </Suspense>
  );
}
