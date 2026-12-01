import { ExternalLink, RotateCcw } from "lucide-react";

import type { Deployment, DeploymentImage, OpsJob } from "../_lib/types";

/**
 * TASK-997 — what an image deploy/rollback job actually did, from the
 * worker's structured record (job.deployment). Never parsed from raw output.
 */
const short = (value?: string | null, n = 12) =>
  value ? value.replace(/^sha256:/, "").slice(0, n) : "—";

function imageLabel(image: DeploymentImage | null) {
  if (!image) return "—";
  const release = image.release;
  const version = release?.version;
  const sha = release?.source_sha || release?.sourceSha;
  return [version && `v${version}`, sha && `@${short(sha, 8)}`, `image ${short(image.image_id)}`]
    .filter(Boolean)
    .join(" ");
}

export default function DeploymentSummary({
  job,
  deployment,
  onRollback,
}: {
  job: OpsJob;
  deployment: Deployment;
  /** Present only when a matching rollback operation exists in the catalog. */
  onRollback?: (deployJobId: string) => void;
}) {
  const rel = deployment.release;
  const rollbackable =
    deployment.action === "deploy" && deployment.phase === "done" && job.state === "succeeded";
  return (
    <div className="w-full space-y-1 rounded-lg border border-white/[0.06] bg-black/20 p-2 font-mono text-caption text-white/55">
      {rel && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5">
          <span className="text-white/80">{rel.tag}</span>
          <span title={rel.source_sha}>source {short(rel.source_sha, 8)}</span>
          <span title={rel.image_ref}>digest {short(rel.digest)}</span>
          {rel.workflow_run_url ? (
            <a
              href={rel.workflow_run_url}
              target="_blank"
              rel="noreferrer"
              className="flex items-center gap-0.5 text-sky-400/80 hover:text-sky-300"
            >
              run {rel.workflow_run_id} <ExternalLink className="h-2.5 w-2.5" />
            </a>
          ) : (
            <span>run {rel.workflow_run_id}</span>
          )}
        </div>
      )}
      {deployment.rollback_of && <div>rollback of job {short(deployment.rollback_of, 8)}</div>}
      <div className="flex flex-wrap gap-x-3">
        <span>
          {deployment.action} · phase {deployment.phase}
          {deployment.failed_phase && ` (failed at ${deployment.failed_phase})`}
        </span>
        {deployment.restored && <span className="text-amber-300/90">previous container restored</span>}
      </div>
      <div title={deployment.previous?.image_ref}>
        last-known-good: <span className="text-white/70">{imageLabel(deployment.previous)}</span>
      </div>
      {deployment.deployed && (
        <div title={deployment.deployed.image_ref}>
          {rollbackable ? "running" : "attempted"}: <span className="text-white/70">{imageLabel(deployment.deployed)}</span>
        </div>
      )}
      {deployment.warnings.map((w) => (
        <div key={w} className="text-amber-300/80">{w}</div>
      ))}
      {job.state === "lost" && (
        <div className="text-red-300">
          Outcome unknown — inspect the target before doing anything. Never re-run blindly.
        </div>
      )}
      {rollbackable && onRollback && (
        <button
          type="button"
          onClick={() => onRollback(job.id)}
          className="mt-1 flex items-center gap-1 rounded-md border border-white/15 px-2 py-0.5 font-sans text-caption text-white/70 hover:text-white"
          title="Open the rollback operation prefilled with this deploy job"
        >
          <RotateCcw className="h-3 w-3" /> Roll back to last-known-good
        </button>
      )}
    </div>
  );
}
