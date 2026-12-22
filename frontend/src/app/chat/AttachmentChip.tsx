"use client";

import { createElement } from "react";
import {
  Archive,
  FileAudio,
  FileCode2,
  FileJson,
  FileSpreadsheet,
  FileText,
  FileVideo,
  File as FileIcon,
  Download,
  Loader2,
} from "lucide-react";
import type { MessageAttachment } from "./useChatStore";

/**
 * AttachmentChip — compact link card for a non-image attachment (TASK-847).
 *
 * Images keep their thumbnail → lightbox path; anything the media store stored
 * as `kind: "file"` (PDF, log, csv, zip, …) renders as this chip instead: an
 * icon chosen from the MIME, the filename, a human size, and a secondary
 * download action. The primary click opens `urls.original` in a new tab so the
 * browser can render inline what it knows how to (PDF, text) and prompt a
 * save for the rest; `urls.download` forces the save dialog.
 *
 * 44px tall to keep the touch target honest on mobile.
 */
export function formatAttachmentSize(bytes: number | undefined): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function attachmentIconFor(mime: string, filename: string | undefined) {
  const m = (mime || "").toLowerCase();
  const ext = (filename || "").split(".").pop()?.toLowerCase() ?? "";
  if (m === "application/pdf") return FileText;
  if (m.startsWith("audio/")) return FileAudio;
  if (m.startsWith("video/")) return FileVideo;
  if (m === "application/json" || ext === "json") return FileJson;
  if (m === "text/csv" || m.includes("spreadsheet") || ["csv", "xlsx", "xls"].includes(ext)) return FileSpreadsheet;
  if (
    m === "application/zip" || m === "application/gzip" || m === "application/x-tar" ||
    ["zip", "gz", "tgz", "tar", "7z", "rar"].includes(ext)
  ) return Archive;
  if (
    m.includes("javascript") || m.includes("typescript") || m.includes("python") || m.includes("xml") ||
    ["py", "ts", "tsx", "js", "jsx", "sh", "yaml", "yml", "toml", "diff", "patch", "sql", "go", "rs"].includes(ext)
  ) return FileCode2;
  if (m.startsWith("text/")) return FileText;
  return FileIcon;
}

export interface AttachmentChipProps {
  attachment: MessageAttachment;
  /** Stop click bubbling (tool cards toggle on click). */
  stopPropagation?: boolean;
  /** Still uploading: the same box, with a spinner where Download will be. */
  uploading?: boolean;
}

export default function AttachmentChip({ attachment, stopPropagation, uploading }: AttachmentChipProps) {
  const name = attachment.filename || attachment.assetId;
  const size = formatAttachmentSize(attachment.sizeBytes);
  const icon = attachmentIconFor(attachment.mimeType, attachment.filename);
  const downloadHref = attachment.urls.download ?? attachment.urls.original;
  const stop = stopPropagation ? (e: React.MouseEvent) => e.stopPropagation() : undefined;
  if (attachment.inline) {
    // TASK-3360: nothing was stored, so there is nothing to open or download.
    return (
      <div
        className="inline-flex min-h-[44px] max-w-full items-center gap-2 rounded-lg border border-white/10 bg-white/[0.04] px-3 py-2 text-body text-white/90"
        data-attachment-kind="inline"
        title={`${name}${size ? ` · ${size}` : ""} · ${attachment.mimeType} · not stored`}
      >
        {createElement(icon, { className: "h-4 w-4 shrink-0 text-white/70", "aria-hidden": true })}
        <span className="min-w-0 truncate font-medium" style={{ maxWidth: "16rem" }}>{name}</span>
        <span className="shrink-0 text-caption text-white/50">{size ? `${size} · ` : ""}not stored</span>
      </div>
    );
  }

  const label = (
    <>
      {createElement(icon, { className: "h-4 w-4 shrink-0 text-white/70", "aria-hidden": true })}
      <span className="min-w-0 truncate font-medium" style={{ maxWidth: "16rem" }}>{name}</span>
      {size && <span className="shrink-0 text-caption text-white/50">{size}</span>}
    </>
  );
  if (uploading) {
    return (
      <div
        className="inline-flex max-w-full items-stretch overflow-hidden rounded-lg border border-white/10 bg-white/[0.04] text-body text-white/90"
        data-attachment-kind="uploading"
        title={`Uploading ${name}`}
      >
        <div className="flex min-h-[44px] min-w-0 items-center gap-2 px-3 py-2">{label}</div>
        <div className="flex min-h-[44px] min-w-[44px] items-center justify-center border-l border-white/10 px-2 text-white/60">
          <Loader2 className="h-4 w-4 animate-spin" aria-label={`Uploading ${name}`} />
        </div>
      </div>
    );
  }

  return (
    <div
      className="inline-flex max-w-full items-stretch overflow-hidden rounded-lg border border-white/10 bg-white/[0.04] text-body text-white/90 transition-colors hover:border-white/25"
      data-attachment-kind="file"
    >
      <a
        href={attachment.urls.original}
        target="_blank"
        rel="noopener noreferrer"
        onClick={stop}
        title={`${name}${size ? ` · ${size}` : ""} · ${attachment.mimeType}`}
        className="flex min-h-[44px] min-w-0 items-center gap-2 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-400/50"
        aria-label={`Open ${name}`}
      >
        {label}
      </a>
      <a
        href={downloadHref}
        download={attachment.filename || undefined}
        onClick={stop}
        className="flex min-h-[44px] min-w-[44px] items-center justify-center border-l border-white/10 px-2 text-white/60 hover:bg-white/[0.06] hover:text-white focus:outline-none focus:ring-2 focus:ring-blue-400/50"
        aria-label={`Download ${name}`}
        title="Download"
      >
        <Download className="h-4 w-4" aria-hidden="true" />
      </a>
    </div>
  );
}
