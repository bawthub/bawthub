import type React from "react";
import type { ToolActivityCall } from "../activity/agentActivity";

/** What every per-tool result body receives from the tool card. */
export interface ToolResultBodyProps {
  call: ToolActivityCall;
  expanded: boolean;
  /** Generic body to render when the result is not in the expected shape. */
  fallback: React.ReactNode;
}
