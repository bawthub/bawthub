export type HealthTone = "good" | "warn" | "bad" | "neutral" | "stale";

export function getHealthTone(value: unknown): HealthTone {
  if (typeof value !== "string") return "stale";

  switch (value.toLowerCase()) {
    case "healthy":
    case "ok":
    case "success":
    case "fresh":
      return "good";
    case "degraded":
    case "warn":
    case "warning":
    case "stale":
      return "warn";
    case "critical":
    case "error":
    case "failed":
      return "bad";
    case "running":
    case "active":
    case "info":
      return "neutral";
    case "unknown":
      return "stale";
    default:
      return "stale";
  }
}
