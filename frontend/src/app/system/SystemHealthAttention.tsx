import { ChevronRight, TriangleAlert } from "lucide-react";
import Link from "@/lib/AppLink";
import type { SystemHealthAlert } from "@/lib/systemHealthView";

export default function SystemHealthAttention({ alerts }: { alerts: readonly SystemHealthAlert[] }) {
  return <>{alerts.map((item) => {
    const critical = item.severity === "CRITICAL";
    return (
      <Link key={item.key} to="/ops/system"
        className={`flex min-h-11 w-full items-start gap-3 rounded-xl border p-3 text-left no-underline transition-colors focus-visible:outline-2 focus-visible:outline-cyan-300 ${
          critical ? "border-red-400/30 bg-red-500/[0.08] hover:bg-red-500/[0.12]" : "border-amber-400/25 bg-amber-400/[0.06] hover:bg-amber-400/10"}`}>
        <TriangleAlert aria-hidden="true" className={`mt-1 h-5 w-5 shrink-0 ${critical ? "text-red-300" : "text-amber-300"}`} />
        <div className="min-w-0 flex-1 break-words">
          <div className={`text-reading font-medium ${critical ? "text-red-100" : "text-amber-100"}`}>{item.label}</div>
          <p className="mt-1 text-body leading-relaxed text-white/70">{item.reason}</p>
        </div>
        <ChevronRight aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-white/60" />
      </Link>
    );
  })}</>;
}
