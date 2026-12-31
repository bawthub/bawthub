/**
 * TASK-1422 "Where to look": the pages to open to check a task's change, each
 * with a few plain steps. Shown first in the task view, in body-size type, so
 * the reader knows exactly what to open without digging through the spec.
 * Paths are app-relative. Normal taps use the existing app/identity; browser
 * modifier-click and long-press can still open a fresh tab.
 */

import type { ReactNode } from "react";
import { ArrowRight, Eye, MapPin } from "lucide-react";
import Link from "@/lib/AppLink";
import type { TaskStatus } from "@/lib/taskStatuses";
import { readCheckLinks } from "@/lib/taskCheckLinks";

/** `raw` is the stored AgentTask.checkLinks JSON; malformed entries are dropped. */
export function CheckLinksBlock({ raw, status, children }: { raw: unknown; status?: TaskStatus; children?: ReactNode }) {
  const needsUser = status === "NEEDS_USER";
  const links = readCheckLinks(raw);
  if (links.length === 0 && !children) return null;
  const HeadingIcon = needsUser ? Eye : MapPin;
  return (
    <section data-task-jump={links.length ? "checks" : undefined} aria-labelledby="check-links-heading" className={`rounded-xl border p-3 sm:p-4 ${needsUser ? "border-amber-300/25 bg-amber-400/[0.05]" : "border-sky-300/20 bg-sky-400/[0.06]"}`}>
      <h4 id="check-links-heading" className="mb-3 flex items-center gap-2 text-reading font-semibold text-white/95">
        <HeadingIcon className={`h-4 w-4 shrink-0 ${needsUser ? "text-amber-300" : "text-sky-300"}`} aria-hidden />
        {needsUser ? "Needs you" : status === "REVIEW" ? "What to check" : "Where to look"}
      </h4>
      {links.length > 0 && <ol className="grid gap-3">
        {links.map((link, index) => (
          <li key={`${index}:${link.path}`} className="min-w-0">
            <Link
              to={link.path}
              className="flex min-h-12 w-full min-w-0 items-center gap-3 rounded-lg border border-white/10 bg-white/[0.05] px-3 py-2.5 text-white/95 transition-colors hover:bg-white/[0.09] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
            >
              <span className="min-w-0 flex-1">
                <span className="block break-words text-reading font-semibold leading-6">{link.label}</span>
                <span className="block truncate text-body leading-5 text-white/55">{link.path}</span>
              </span>
              <ArrowRight className="h-5 w-5 shrink-0 text-sky-200" aria-hidden />
            </Link>
            <ol className={`mt-2 list-decimal space-y-1 pl-8 pr-1 text-reading leading-6 marker:text-white/50 ${needsUser ? "font-medium text-amber-300" : "text-white/85"}`}>
              {link.steps.map((step, stepIndex) => <li key={stepIndex} className="break-words pl-1">{step}</li>)}
            </ol>
          </li>
        ))}
      </ol>}
      {children && (
        <div className={links.length > 0 ? "mt-4 border-t border-sky-300/15 pt-4" : undefined}>
          {children}
        </div>
      )}
    </section>
  );
}
