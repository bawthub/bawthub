/**
 * TASK-3558 "Design spec": the Playground artifacts a task names as its spec
 * (an approved mockup, a reference page). Each row opens that exact artifact
 * over the page. Titles come from the artifact's metadata, read once when
 * the card opens (metadata only; opening it here never marks it read).
 */

import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Palette } from "lucide-react";
import Link from "@/lib/AppLink";
import { playgroundArtifactPath } from "@/lib/playgroundPath";
import { readSpecArtifacts, type SpecArtifact } from "@/lib/taskSpecArtifacts";
import { getArtifact, kindLabel, revisionOf } from "../../playground/api";

const SECTION_LABEL = "text-caption font-semibold uppercase tracking-[0.14em] text-white/55";

function SpecArtifactRow({ spec }: { spec: SpecArtifact }) {
  const meta = useQuery({
    queryKey: ["task-spec-artifact", spec.id],
    queryFn: ({ signal }) => getArtifact(spec.id, signal),
    staleTime: 60_000,
  });
  const artifact = meta.data ?? null;
  const title = artifact?.title || spec.caption || "Playground artifact";
  const details = [
    artifact ? kindLabel(artifact.kind) : null,
    spec.revision ? `revision ${spec.revision}` : null,
    spec.revision && artifact && revisionOf(artifact) > spec.revision ? `now at ${revisionOf(artifact)}` : null,
    !artifact && meta.isFetched ? "unavailable" : null,
  ].filter(Boolean).join(" · ");
  return (
    <li className="min-w-0">
      <Link
        to={playgroundArtifactPath(spec.id)}
        className="flex min-h-12 w-full min-w-0 items-center gap-3 rounded-xl border border-white/8 bg-white/[0.03] px-3 py-2.5 text-white/90 transition-colors hover:bg-white/[0.07] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
      >
        <span className="min-w-0 flex-1">
          <span className="block break-words text-body font-semibold leading-5">{title}</span>
          {spec.caption && spec.caption !== title && (
            <span className="mt-0.5 block break-words text-body leading-5 text-white/70">{spec.caption}</span>
          )}
          <span className="mt-0.5 block truncate text-caption leading-5 text-white/50">
            {details ? `${details} · ` : ""}{spec.id}
          </span>
        </span>
        <ArrowRight className="h-5 w-5 shrink-0 text-sky-200" aria-hidden />
      </Link>
    </li>
  );
}

/** `raw` is the stored AgentTask.specArtifacts JSON; nothing renders when it lists none. */
export default function TaskSpecArtifacts({ raw }: { raw: unknown }) {
  const specs = readSpecArtifacts(raw);
  if (specs.length === 0) return null;
  return (
    <section data-task-jump="Design spec" aria-labelledby="spec-artifacts-heading" className="space-y-2">
      <h4 id="spec-artifacts-heading" className={`flex items-center gap-1.5 ${SECTION_LABEL}`}>
        <Palette className="h-3.5 w-3.5 shrink-0" aria-hidden />
        Design spec
      </h4>
      <ul className="grid gap-2">
        {specs.map((spec) => <SpecArtifactRow key={spec.id} spec={spec} />)}
      </ul>
    </section>
  );
}
