import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { BOTS_QUERY_KEY } from "@/lib/useBots";

/** Hand off a saved Setup bot to the chat route and its shared bot catalog. */
export function useOpenSetupChat(clearWizardStorage: () => void) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  return async (slug: string) => {
    // Setup's integration panels can cache an empty catalog before creation.
    // App-shell event listeners aren't mounted here. Reset this query so chat
    // waits for the live roster instead of validating against the cached empty one.
    await queryClient.resetQueries({ queryKey: BOTS_QUERY_KEY, exact: true });
    clearWizardStorage();
    navigate(`/chat/${encodeURIComponent(slug)}`, { replace: true });
  };
}
