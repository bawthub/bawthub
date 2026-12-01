import { useStateChangePulse } from "@/lib/motion";

/** A connection is a persistent state: enter once, never blink while idle. */
export function ConnectionStateDot({ status }: { status: string }) {
  const ref = useStateChangePulse<HTMLSpanElement>(status);
  return <span ref={ref} className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${
    status === "connected" ? "bg-emerald-400" :
    status === "reconnecting" ? "bg-amber-400" : "bg-red-500"
  }`} />;
}
