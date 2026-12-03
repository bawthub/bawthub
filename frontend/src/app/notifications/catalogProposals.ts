import { create } from "zustand";
import { api } from "@/app/(app)/(dashboard)/tools/approvals/_lib/types";
import type { ProposalBatch } from "@/app/(app)/(dashboard)/tools/approvals/_lib/catalogProposals";

/**
 * Pending ops catalog edit batches (TASK-2713). One app-wide copy so the
 * approvals page, the bell and the nav count the same batches. Loaded by the
 * layout's PendingApprovalsSync and refreshed from the `ops_catalog` state
 * topic; each batch counts as one approval, however many operations it edits.
 */
type CatalogProposalsState = {
  batches: ProposalBatch[];
  /** Last load failure, cleared by the next successful load. */
  error: string | null;
  loaded: boolean;
  load: () => Promise<void>;
};

export const useCatalogProposals = create<CatalogProposalsState>()((set) => ({
  batches: [],
  error: null,
  loaded: false,
  load: async () => {
    try {
      const r = await api<{ batches: ProposalBatch[] }>("/ops/catalog-proposals?status=pending");
      set({ batches: r.batches ?? [], error: null, loaded: true });
    } catch (e) {
      // Keep the last known batches: a failed refresh must not hide them.
      set({ error: e instanceof Error ? e.message : "Couldn't load proposed catalog edits", loaded: true });
    }
  },
}));

export function usePendingCatalogBatchCount(): number {
  return useCatalogProposals((s) => s.batches.length);
}
