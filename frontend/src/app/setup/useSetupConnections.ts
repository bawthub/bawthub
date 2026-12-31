import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toolsApi } from "@/app/tools/api";
import { refreshJobModel } from "@/app/tools/jobModel";
import type { ModelAccessPath } from "@/lib/api-types";
import { useModelEndpoints } from "@/app/models/useModelEndpoints";
import { getConnection, type ReadyConnection } from "./connection";
import type { Answer } from "./connectOptions";
import { unfinishedAnswer } from "./ConnectStep";
import { selectSetupRoute, selectedModelIssue } from "./connectionValidation";
import { applyTenantSeed, TENANT_AGENT_BACKEND } from "./api";
import { type FirstBotDraft } from "./FirstBotPanel";
import { type TeamModelOption } from "./presetLineup";
import type { MainStep } from "./wizardSteps";

interface SetupConnectionsInput {
  adminReady: boolean;
  mainStep: MainStep;
  draft: FirstBotDraft;
  setDraft: Dispatch<SetStateAction<FirstBotDraft>>;
}

/** The seeded model library, the connection being set up, and the models the team can run on. */
export function useSetupConnections({ adminReady, mainStep, draft, setDraft }: SetupConnectionsInput) {
  const queryClient = useQueryClient();
  const [routes, setRoutes] = useState<ModelAccessPath[] | null>(null);
  const [providersError, setProvidersError] = useState<string | null>(null);
  const routeRefresh = useRef({ issued: 0, applied: 0 });
  const [answer, setAnswer] = useState<Answer | null>(unfinishedAnswer);
  const [testing, setTesting] = useState(false);
  const [deciding, setDeciding] = useState(false);
  // undefined while loading; null until one has answered a test message.
  const [connection, setConnection] = useState<ReadyConnection | null | undefined>(undefined);
  const [seeded, setSeeded] = useState(false);
  const [seedError, setSeedError] = useState<string | null>(null);
  const [prepareAttempt, setPrepareAttempt] = useState(0);
  const endpoints = useModelEndpoints(seeded ? { kind: "agent", backend: TENANT_AGENT_BACKEND } : null);
  const eligibleEndpoints = (endpoints.data ?? []).filter((endpoint) => endpoint.eligibility?.eligible !== false);
  // A repeated model name gets its account; if the account repeats too (one
  // account, two APIs), its access path instead, so every choice differs.
  const counts = (labels: string[]) => labels.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map<string, number>());
  const nameCounts = counts(eligibleEndpoints.map((endpoint) => endpoint.display_name));
  const withAccount = eligibleEndpoints.map((endpoint) =>
    (nameCounts.get(endpoint.display_name) ?? 0) > 1 && endpoint.connection?.label
      ? `${endpoint.display_name} · ${endpoint.connection.label}`
      : endpoint.display_name);
  const accountCounts = counts(withAccount);
  const teamModels: TeamModelOption[] = eligibleEndpoints.map((endpoint, i) => ({
    id: endpoint.id,
    label: (accountCounts.get(withAccount[i]) ?? 0) > 1 ? `${endpoint.display_name} · ${endpoint.access_path_key}` : withAccount[i],
    vendor: endpoint.access_vendor,
  }));
  const modelIssue = selectedModelIssue(draft.endpointId, endpoints.data, routes, providersError ?? endpoints.error?.message ?? null, draft.accessKey);

  // The same access-path list the admin catalog uses, filtered to what the
  // tenant's bridge can run; each path carries its credential's live state.
  const refreshProviders = useCallback(async (invalidate = false) => {
    const refresh = routeRefresh.current;
    const request = ++refresh.issued;
    if (invalidate) {
      // A credential write makes all earlier reads suspect, even while the
      // replacement is pending. Hide route choices, not credential controls.
      refresh.applied = request;
      setRoutes(null);
      setProvidersError(null);
    }
    try {
      const { access_paths } = await toolsApi.getModelAccessPaths(undefined, TENANT_AGENT_BACKEND);
      if (request < refresh.applied) return null;
      refresh.applied = request;
      // An unchanged answer keeps the same array, so a background check
      // doesn't re-render the cards or refetch account state.
      setRoutes((current) => current && JSON.stringify(current) === JSON.stringify(access_paths) ? current : access_paths);
      setProvidersError(null);
      return access_paths;
    } catch (error) {
      if (request < refresh.applied) return null;
      refresh.applied = request;
      setRoutes(null);
      setProvidersError(error instanceof Error ? error.message : "Provider routes failed");
      return null;
    }
  }, []);

  // Every step reads connection state on entry, and a new connection re-reads
  // it; nothing re-checks in the background. Access paths exist only once the
  // seed has run.
  useEffect(() => {
    if (!seeded) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) void refreshProviders();
    });
    return () => { cancelled = true; };
  }, [seeded, mainStep, refreshProviders]);

  /** The connection every bot starts on. On load it never replaces a model already picked. */
  const applyConnection = useCallback((next: ReadyConnection, loaded = false) => {
    setConnection(next);
    setDraft((current) => loaded && current.endpointId !== null ? current
      : { ...selectSetupRoute(current, next.access_key), endpointId: next.endpoint_id, modelKey: next.model_id });
  }, [setDraft]);

  function changeConnection(next: ReadyConnection | null) {
    if (!next) {
      setConnection(null);
      return;
    }
    applyConnection(next);
    void queryClient.invalidateQueries({ queryKey: ["model-catalog"] });
    // The server may have picked a background model on this connection too.
    void refreshJobModel(queryClient);
    void refreshProviders(true);
  }

  // The model library (catalog schema + standard access paths) has to exist
  // before anything can be connected. Idempotent; once per visit.
  useEffect(() => {
    if (!adminReady || seeded) return;
    let active = true;
    void applyTenantSeed().then(() => getConnection()).then(
      (chosen) => {
        if (!active) return;
        if (chosen) {
          applyConnection(chosen, true);
          setAnswer(null);
        } else setConnection(null);
        setSeedError(null);
        setSeeded(true);
      },
      (error: unknown) => {
        if (active) setSeedError(error instanceof Error ? error.message : "Getting setup ready failed");
      },
    );
    return () => { active = false; };
  }, [adminReady, seeded, prepareAttempt, applyConnection]);

  /** Gets the model library ready again after that failed. */
  function retryPrepare() {
    setSeedError(null);
    setPrepareAttempt((attempt) => attempt + 1);
  }

  /** Why the custom bot's model can't be used right now, read fresh; null when it can. */
  async function recheckModel() {
    const [freshPaths, freshEndpoints] = await Promise.all([refreshProviders(), endpoints.refetch()]);
    return selectedModelIssue(draft.endpointId, freshEndpoints.data, freshPaths, freshEndpoints.error?.message ?? (!freshPaths ? "Connection check failed. Try again." : null), draft.accessKey);
  }

  return {
    seeded, seedError, retryPrepare, routes, endpoints, eligibleEndpoints, teamModels, modelIssue, recheckModel,
    answer, setAnswer, testing, setTesting, deciding, setDeciding, connection, changeConnection,
  };
}

export type SetupConnections = ReturnType<typeof useSetupConnections>;
