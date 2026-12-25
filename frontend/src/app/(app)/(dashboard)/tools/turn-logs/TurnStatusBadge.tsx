import { getHealthTone } from "@/app/(app)/(dashboard)/tools/_lib/health";
import { Badge } from "@/lib/ui";
import { turnState } from "./turnLogMessages";

/** A turn's state in the same words in the list and in the open turn. */
export default function TurnStatusBadge({ status }: { status?: string }) {
  if (!status) return null;
  const state = turnState(status);
  if (state === "running") return <Badge tone="good">Running</Badge>;
  if (state === "failed") return <Badge tone="bad">Failed</Badge>;
  return <Badge tone={getHealthTone(status)}>{status.toLowerCase() === "ok" ? "OK" : status}</Badge>;
}
