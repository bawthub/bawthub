export type OpsServiceCapability = { operation: string; action: string; args: Record<string, string> };

type TargetedOperation = {
  enabled: boolean;
  executor_kind: string | null;
  command_script: string | null;
  args_schema_json: string | null;
};
const PROJECT = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const SERVICE = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;
const OPERATION = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Link to the owning control surface, never a direct mutation route. */
export function serviceRunHref(id: string, capability: OpsServiceCapability): string {
  // TTS restart must create its durable GPU fence through the voice controller;
  // the generic Run dialog intentionally cannot admit this operation.
  if (id === "bawthub.tts" && capability.operation === "bawthub.restart-tts"
    && capability.action === "restart" && Object.keys(capability.args).length === 0) return "/voice/voices";
  const params = new URLSearchParams({
    tab: "operations", service: id, operation: capability.operation, action: capability.action,
    args: JSON.stringify(capability.args),
  });
  return `/ops/approvals?${params}`;
}

/** A stale catalog snapshot or hand-edited URL cannot preselect another target. */
export function validateServiceRunTarget(op: TargetedOperation, id: string, args: unknown): args is Record<string, string> {
  const [project, service, extra] = id.split(".");
  if (!op.enabled || op.executor_kind !== "docker" || !PROJECT.test(project || "")
    || !SERVICE.test(service || "") || extra !== undefined || !object(args)) return false;
  const pairs = Object.entries(args);
  if (pairs.length > 1 || pairs.some(([key, val]) => ["__proto__", "constructor", "prototype"].includes(key)
    || typeof val !== "string" || !SERVICE.test(val))) return false;
  try {
    const spec: unknown = JSON.parse(op.command_script || "");
    const schema: unknown = JSON.parse(op.args_schema_json || "");
    if (!object(spec) || !object(schema) || spec.compose_project !== project || schema.type !== "object"
      || schema.additionalProperties !== false || !object(schema.properties)) return false;
    if (typeof spec.compose_service === "string" && spec.compose_service === service
      && spec.compose_service_from_arg === undefined) return pairs.length === 0;
    const selector = spec.compose_service_from_arg;
    if (typeof selector !== "string" || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(selector)
      || spec.compose_service !== undefined || pairs.length !== 1 || pairs[0][0] !== selector
      || pairs[0][1] !== service || !OPERATION.test(selector)) return false;
    const property = schema.properties[selector];
    return object(property) && property.type === "string" && Array.isArray(property.enum)
      && property.enum.includes(service) && Array.isArray(schema.required) && schema.required.includes(selector);
  } catch {
    return false;
  }
}
