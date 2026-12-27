import { Loader2 } from "lucide-react";

export default function ApprovalLoading() {
  return (
    <p role="status" className="flex items-center justify-center gap-2 py-16 text-body text-white/70">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Loading approval…
    </p>
  );
}
