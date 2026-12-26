import { confirmAction } from "@/lib/ui/confirmAction";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { notify } from "@/lib/notifications/notify";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";

interface CatalogAction { action: () => Promise<unknown>; successMessage?: string }

/** Saves one change to the model catalog, says how it went, and reads the catalog again. */
export function useCatalogMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async ({ action }: CatalogAction) => action(),
    onSuccess: (_, { successMessage }) => {
      notify.success(successMessage ?? "Model settings saved.");
      void qc.invalidateQueries({ queryKey: ["model-catalog"] });
    },
    onError: (error) => notifyRequestFailure(error, "Could not save model settings."),
  });
}

export type CatalogMutation = ReturnType<typeof useCatalogMutation>;

export async function confirmDelete(label: string, kept: string, action: () => Promise<unknown>, mutation: CatalogMutation) {
  if (await confirmAction({ title: `Delete ${label}?`, description: `${kept}In-use records cannot be deleted.`, confirmLabel: "Delete" })) mutation.mutate({ action, successMessage: `${label} deleted.` });
}
