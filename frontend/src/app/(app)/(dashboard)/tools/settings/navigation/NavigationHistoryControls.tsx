"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, History, Loader2, RotateCcw, Undo2 } from "lucide-react";
import { useState } from "react";
import { Badge, Button, FormSheet } from "@/lib/ui";
import {
  fetchNavigationRevisions,
  NAVIGATION_QUERY_KEY,
  resetNavigationMenu,
  restoreNavigationRevision,
  useNavigationQuery,
  type NavigationSaveError,
} from "@/lib/navigation/client";
import { menuVersion } from "@/lib/navigation/menus";
import type {
  NavigationMenuKey,
  NavigationRevision,
} from "@/lib/navigation/types";

const MENU_LABELS: Record<NavigationMenuKey, string> = {
  home: "Home",
  main: "Menu",
  tools: "Tools",
};

type PendingAction =
  | { kind: "restore"; revision: NavigationRevision }
  | { kind: "reset" };

export default function NavigationHistoryControls({ menuKey }: { menuKey: NavigationMenuKey }) {
  const queryClient = useQueryClient();
  const navigation = useNavigationQuery();
  const [open, setOpen] = useState(false);
  const [pendingAction, setPendingAction] = useState<PendingAction | null>(null);
  const [error, setError] = useState<NavigationSaveError | null>(null);
  const currentVersion = menuVersion(navigation.data, menuKey);
  const label = MENU_LABELS[menuKey];

  const revisions = useQuery({
    queryKey: ["navigation-revisions", menuKey],
    queryFn: () => fetchNavigationRevisions(menuKey),
    enabled: open,
    staleTime: 0,
  });

  const mutation = useMutation({
    mutationFn: async (action: PendingAction) => {
      const request = { menuKey, expectedVersion: currentVersion };
      return action.kind === "restore"
        ? restoreNavigationRevision(action.revision.id, request)
        : resetNavigationMenu(request);
    },
    onSuccess: (payload) => {
      queryClient.setQueryData(NAVIGATION_QUERY_KEY, payload);
      void queryClient.invalidateQueries({ queryKey: ["navigation-revisions", menuKey] });
      setPendingAction(null);
      setError(null);
    },
    onError: (cause: NavigationSaveError) => {
      if (cause.current) queryClient.setQueryData(NAVIGATION_QUERY_KEY, cause.current);
      setError(cause);
    },
  });

  const close = () => {
    if (mutation.isPending) return;
    setOpen(false);
    setPendingAction(null);
    setError(null);
  };

  return (
    <>
      <div className="mb-4 flex min-h-11 items-center justify-between gap-3 rounded-xl border border-sky-200/[0.1] bg-white/[0.025] px-3 py-2">
        <div className="min-w-0">
          <p className="text-caption font-semibold text-[var(--text-primary)]">{label} configuration</p>
          <p className="text-caption text-[var(--text-muted)]">Version {currentVersion}</p>
        </div>
        <Button type="button" variant="secondary" size="md" className="min-h-11" onClick={() => setOpen(true)}>
          <History className="h-4 w-4" /> History & reset
        </Button>
      </div>

      {open ? (
        <FormSheet
          title={`${label} history`}
          description="Restoring or resetting creates a new version. Existing history is never erased."
          icon={<div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-300/20 bg-cyan-400/10 text-cyan-200"><History className="h-5 w-5" /></div>}
          onClose={close}
        >
          <div className="mx-auto max-w-2xl">
            {error ? (
              <div role="alert" className="mb-4 rounded-xl border border-amber-300/20 bg-amber-400/[0.08] p-4 text-body text-amber-50">
                <p className="font-semibold">Could not update {label.toLowerCase()} navigation</p>
                <p className="mt-1 text-amber-100/70">{error.message}</p>
                {error.status === 409 ? (
                  <Button type="button" variant="secondary" size="md" className="mt-3 min-h-11" onClick={() => void revisions.refetch()}>
                    Reload history
                  </Button>
                ) : null}
              </div>
            ) : null}

            {pendingAction ? (
              <Confirmation
                action={pendingAction}
                label={label}
                pending={mutation.isPending}
                onCancel={() => setPendingAction(null)}
                onConfirm={() => mutation.mutate(pendingAction)}
              />
            ) : (
              <>
                <div className="mb-5 rounded-2xl border border-red-300/15 bg-red-400/[0.045] p-4">
                  <div className="flex items-start gap-3">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-200/80" />
                    <div className="min-w-0 flex-1">
                      <p className="text-body font-semibold text-red-50">Reset to shipped defaults</p>
                      <p className="mt-1 text-caption leading-relaxed text-red-100/60">Replaces only the {label.toLowerCase()} arrangement. Shared custom destinations and revision history stay intact.</p>
                    </div>
                  </div>
                  <Button type="button" variant="danger" size="lg" className="mt-4 min-h-11 w-full sm:w-auto" onClick={() => setPendingAction({ kind: "reset" })}>
                    <RotateCcw className="h-4 w-4" /> Reset {label}
                  </Button>
                </div>

                <div className="mb-3 flex items-center justify-between gap-3">
                  <div>
                    <h3 className="text-body font-semibold text-[var(--text-primary)]">Saved versions</h3>
                    <p className="mt-0.5 text-caption text-[var(--text-muted)]">Newest first</p>
                  </div>
                  <Badge tone="stale">Current v{currentVersion}</Badge>
                </div>

                {revisions.isLoading ? (
                  <div className="flex min-h-32 items-center justify-center text-white/50"><Loader2 className="h-5 w-5 animate-spin" /></div>
                ) : revisions.isError ? (
                  <div className="rounded-xl border border-amber-300/20 bg-amber-400/[0.08] p-4 text-body text-amber-50">Could not load revision history.</div>
                ) : (
                  <div className="space-y-2">
                    {(revisions.data ?? []).map((revision) => {
                      const isCurrent = revision.version === currentVersion;
                      return (
                        <div key={revision.id} className="flex min-h-16 items-center gap-3 rounded-xl border border-sky-200/[0.1] bg-white/[0.025] p-3">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-body font-semibold text-[var(--text-primary)]">Version {revision.version}</span>
                              {isCurrent ? <Badge tone="good">Current</Badge> : null}
                            </div>
                            <p className="mt-1 truncate text-caption text-[var(--text-muted)]">{formatRevisionDate(revision.createdAt)} · {revision.authorId}</p>
                          </div>
                          {isCurrent ? null : (
                            <Button type="button" variant="secondary" size="md" className="min-h-11" onClick={() => setPendingAction({ kind: "restore", revision })}>
                              <Undo2 className="h-4 w-4" /> Restore
                            </Button>
                          )}
                        </div>
                      );
                    })}
                    {(revisions.data ?? []).length === 0 ? (
                      <p className="rounded-xl border border-dashed border-white/10 px-4 py-8 text-center text-body text-[var(--text-muted)]">No saved versions yet.</p>
                    ) : null}
                  </div>
                )}
              </>
            )}
          </div>
        </FormSheet>
      ) : null}
    </>
  );
}

function Confirmation({
  action,
  label,
  pending,
  onCancel,
  onConfirm,
}: {
  action: PendingAction;
  label: string;
  pending: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const restoring = action.kind === "restore";
  return (
    <div className="rounded-2xl border border-amber-300/20 bg-amber-400/[0.06] p-5">
      <div className="flex items-start gap-3">
        <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-200" />
        <div>
          <h3 className="text-reading font-semibold text-amber-50">
            {restoring ? `Restore version ${action.revision.version}?` : `Reset ${label} to defaults?`}
          </h3>
          <p className="mt-2 text-body leading-relaxed text-amber-100/70">
            {restoring
              ? "The selected snapshot becomes the live arrangement as a new version. Newer revisions remain available."
              : "The current arrangement will be replaced by the latest shipped defaults as a new version."}
          </p>
        </div>
      </div>
      <div className="mt-6 grid grid-cols-2 gap-3">
        <Button type="button" variant="secondary" size="lg" className="min-h-11" disabled={pending} onClick={onCancel}>Cancel</Button>
        <Button type="button" variant={restoring ? "primary" : "danger"} size="lg" className="min-h-11" disabled={pending} onClick={onConfirm}>
          {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : restoring ? <Undo2 className="h-4 w-4" /> : <RotateCcw className="h-4 w-4" />}
          {restoring ? "Restore" : "Reset"}
        </Button>
      </div>
    </div>
  );
}

function formatRevisionDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown date";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}
