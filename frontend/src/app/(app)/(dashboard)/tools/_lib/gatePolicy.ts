/**
 * Approval-policy shapes the tools pages read from llm-bawt. Types only: the
 * server decides every gate and previews via POST /tool-approval-policies/preview.
 * The JavaScript approximation in approvalGate.ts is test-only (see its header).
 */

export type GatePolicy = {
  id: string;
  enabled: boolean;
  backend_scope: string;
  tool_name: string;
  matcher_type: string;
  pattern: string;
  field: string;
  action: string;
  severity: string;
  order: number;
};

export type ToolInput = Record<string, unknown> | string | null | undefined;
