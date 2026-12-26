import { useState, useCallback } from "react";
import { Copy, ExternalLink, Check } from "lucide-react";
import { type AgentProject } from "@/app/tasks/api";
import { getClientOrigin } from "@/lib/agentOrigin";
import { copyToClipboard } from "@/lib/clipboard";

/** Copies the project's context or its API URL; shown on the card and in its details. */
export function ProjectCopyButtons({ project, className }: { project: AgentProject; className: string }) {
  const [copiedContext, setCopiedContext] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const handleCopyContext = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    const value = project.contextPrompt || "";
    if (!value) return;
    if (await copyToClipboard(value)) {
      setCopiedContext(true);
      setTimeout(() => setCopiedContext(false), 2000);
    }
  }, [project.contextPrompt]);

  const handleCopyLink = useCallback(async (e: React.MouseEvent) => {
    e.stopPropagation();
    const url = getClientOrigin() + "/api/tasks/projects/" + project.id;
    if (await copyToClipboard(url)) {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 2000);
    }
  }, [project.id]);

  return (
    <>
      <button type="button" onClick={handleCopyContext} className={className} title="Copy project context">
        {copiedContext ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
      </button>
      <button type="button" onClick={handleCopyLink} className={className} title="Copy project API URL">
        {copiedLink ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <ExternalLink className="h-3.5 w-3.5" />}
      </button>
    </>
  );
}
