"use client";

import { useState, useCallback, useRef, useMemo } from "react";
import { ImagePlus, Loader2, Clipboard, ChevronRight } from "lucide-react";
import ImageLightbox from "@/app/chat/ImageLightbox";
import { uploadImage } from "@/lib/uploads";
import type { TaskImageEdit } from "@/app/tasks/taskImageEdit";
import { notify } from "@/app/notifications";
import { notifyRequestFailure, unreportedFailureCount } from "@/app/notifications/notifyRequestFailure";
import TaskAttachmentEditor from "./TaskAttachmentEditor";
import {
  groupTaskImages,
  type ImageGroup,
  type ImageGroupKey,
  type ImageLabels,
} from "@/lib/taskImageLabels";

interface TaskAttachmentsProps {
  taskId: string;
  imageUrls: string[];
  /** TASK-2494: role and caption per image; images without one are Unsorted. */
  imageLabels?: ImageLabels;
  editable: boolean;
  /** Names only the images and labels that change, so concurrent edits elsewhere survive (TASK-1543). */
  onEdit: (edit: TaskImageEdit) => boolean | Promise<boolean>;
}

const GROUP_HINT: Partial<Record<ImageGroupKey, string>> = {
  history: "Earlier results, kept for reference",
  unsorted: "Older attachments with no recorded purpose",
};

/** Groups open by default: what was asked and what was built; a small Unsorted set when it is all there is. */
function openByDefault(group: ImageGroup, groups: ImageGroup[]): boolean {
  if (group.key === "requirement" || group.key === "result") return true;
  return group.key === "unsorted" && groups.length === 1 && group.items.length <= 6;
}

/** Snapshot the opened group for browsing. The viewer never changes it. */
interface Viewer {
  title: string;
  urls: string[];
  index: number;
}

export default function TaskAttachments({
  taskId,
  imageUrls,
  imageLabels = {},
  editable,
  onEdit,
}: TaskAttachmentsProps) {
  const [uploading, setUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [viewer, setViewer] = useState<Viewer | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [openGroups, setOpenGroups] = useState<Partial<Record<ImageGroupKey, boolean>>>({});
  const headingRef = useRef<HTMLSpanElement>(null);
  const groups = useMemo(() => groupTaskImages(imageUrls, imageLabels), [imageUrls, imageLabels]);
  const dragCounterRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleUploadFiles = useCallback(
    async (files: File[]) => {
      const imageFiles = files.filter((f) => f.type.startsWith("image/"));
      if (imageFiles.length === 0) return;
      setUploading(true);
      try {
        const results = await Promise.allSettled(
          imageFiles.map(async (file) => {
            const dataUrl = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(reader.result as string);
              reader.onerror = reject;
              reader.readAsDataURL(file);
            });
            return uploadImage(dataUrl, file.name, { taskId });
          }),
        );
        // Attach the images that did upload, then report the ones that didn't.
        const urls = results.flatMap((r) => (r.status === "fulfilled" ? [r.value.url] : []));
        // Images added here by hand are references for the work (TASK-2494); the owner can relabel them.
        if (urls.length > 0) onEdit({ add: urls, labels: Object.fromEntries(urls.map((u) => [u, { role: "requirement" }])) });
        if (results.some((r) => r.status === "rejected")) console.error("Failed to upload image:", results);
        const failed = unreportedFailureCount(results);
        if (failed > 0) {
          notify.error(failed === 1 ? "Couldn't upload an image" : `Couldn't upload ${failed} images`, { source: "Tasks" });
        }
      } catch (err) {
        console.error("Failed to upload image:", err);
        notifyRequestFailure(err, "Couldn't upload the images", { source: "Tasks" });
      } finally {
        setUploading(false);
      }
    },
    [taskId, onEdit],
  );

  const handlePaste = useCallback(
    (e: React.ClipboardEvent) => {
      if (!editable) return;
      const items = Array.from(e.clipboardData.items);
      const imageFiles = items
        .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
        .map((item) => item.getAsFile())
        .filter((f): f is File => f !== null);
      if (imageFiles.length > 0) {
        e.preventDefault();
        void handleUploadFiles(imageFiles);
      }
    },
    [editable, handleUploadFiles],
  );

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current += 1;
    if (e.dataTransfer.types.includes("Files")) setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDragging(false);
    }
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      e.stopPropagation();
      dragCounterRef.current = 0;
      setIsDragging(false);
      if (!editable) return;
      const files = Array.from(e.dataTransfer.files);
      if (files.length > 0) void handleUploadFiles(files);
    },
    [editable, handleUploadFiles],
  );

  const handleFileSelect = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? []);
      if (files.length > 0) void handleUploadFiles(files);
      e.target.value = "";
    },
    [handleUploadFiles],
  );

  const hasImages = imageUrls.length > 0;
  const isOpen = (group: ImageGroup) => openGroups[group.key] ?? openByDefault(group, groups);
  const toggle = (group: ImageGroup) => setOpenGroups((prev) => ({ ...prev, [group.key]: !isOpen(group) }));

  // Slides follow the live labels; an image removed from the task drops out.
  const onTask = new Set(imageUrls);
  const viewerUrls = viewer ? viewer.urls.filter((u) => onTask.has(u)) : [];
  const slides = viewerUrls.map((url, i) => ({
    src: url,
    original: url,
    alt: imageLabels[url]?.caption ?? `${viewer?.title ?? "Attachment"} ${i + 1}`,
    caption: imageLabels[url]?.caption,
  }));

  const attachmentList = (
    <div
      onPaste={handlePaste}
      onDragEnter={editable ? handleDragEnter : undefined}
      onDragLeave={editable ? handleDragLeave : undefined}
      onDragOver={editable ? handleDragOver : undefined}
      onDrop={editable ? handleDrop : undefined}
      className="relative"
    >
      <div className="flex items-center justify-between mb-2">
        <span ref={headingRef} tabIndex={-1} className="text-caption font-semibold uppercase tracking-[0.14em] text-white/55 focus-visible:outline-2 focus-visible:outline-sky-300">
          Attachments{hasImages ? ` (${imageUrls.length})` : ""}
        </span>
        {editable && (
          <div className="flex items-center gap-2">
            {uploading && <Loader2 className="h-3 w-3 text-blue-400 animate-spin" />}
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="touch-hit inline-flex items-center gap-1 rounded-md px-2 py-1 text-caption text-white/55 transition hover:text-blue-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-300/70"
            >
              <ImagePlus className="h-3 w-3" /> Add
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/jpeg,image/png,image/gif,image/webp"
              className="hidden"
              onChange={handleFileSelect}
            />
          </div>
        )}
      </div>

      {hasImages && (
        <div className="mb-2 space-y-1.5">
          {groups.map((group) => {
            const open = isOpen(group);
            const panelId = `task-${taskId}-images-${group.key}`;
            return (
              <section key={group.key} aria-label={`${group.title} images`} className="rounded-lg border border-white/[0.07] bg-white/[0.02]">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-controls={panelId}
                  onClick={() => toggle(group)}
                  className="touch-hit flex w-full min-h-11 items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition hover:bg-white/[0.04] focus-visible:outline-2 focus-visible:outline-sky-300"
                >
                  <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-white/45 transition-transform ${open ? "rotate-90" : ""}`} />
                  <span className="min-w-0 flex-1">
                    <span className="text-body font-medium text-white/85">{group.title}</span>{" "}
                    <span className="ml-1 text-caption tabular-nums text-white/45">{group.items.length}</span>
                    {!open && GROUP_HINT[group.key] && (
                      <>{" "}<span className="block truncate text-caption text-white/35">{GROUP_HINT[group.key]}</span></>
                    )}
                  </span>
                  {!open && (
                    <span className="flex shrink-0 -space-x-3" aria-hidden="true">
                      {group.items.slice(0, 3).map((item) => (
                        <img key={item.url} src={item.url} alt="" loading="lazy" className="h-7 w-10 rounded border border-slate-900 object-cover" />
                      ))}
                    </span>
                  )}
                </button>
                {open && (
                  <ul id={panelId} className="flex flex-wrap gap-2 px-2.5 pb-2.5">
                    {group.items.map((item, i) => (
                      <li key={item.url} className="w-28 max-w-full @sm:w-36">
                        <button
                          type="button"
                          onClick={() => setViewer({ title: group.title, urls: group.items.map((g) => g.url), index: i })}
                          aria-label={`Open ${group.title.toLowerCase()} image ${i + 1} of ${group.items.length}${item.caption ? `: ${item.caption}` : ""}`}
                          className="block w-full overflow-hidden rounded-lg border border-white/10 transition hover:border-white/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
                        >
                          <img src={item.url} alt="" className="h-[4.5rem] w-full object-cover @sm:h-24" loading="lazy" />
                        </button>
                        {item.caption && (
                          <p className="mt-1 line-clamp-2 break-words text-caption leading-snug text-white/60">{item.caption}</p>
                        )}
                        {editable && (
                          <button
                            type="button"
                            onClick={() => setEditing(item.url)}
                            aria-label={`Edit attachment ${i + 1} in ${group.title}${item.caption ? `: ${item.caption}` : ""}`}
                            className="mt-2 min-h-11 w-full rounded-lg border border-white/10 px-2 text-caption font-medium text-white/80 transition hover:bg-white/[0.08] focus-visible:outline-2 focus-visible:outline-sky-300"
                          >
                            Edit attachment
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            );
          })}
        </div>
      )}

      {/* Paste/drop zone — compact inline */}
      {editable && !hasImages && (
        <div
          className={`rounded-lg border border-dashed px-3 py-2 text-center transition ${
            isDragging
              ? "border-blue-400/50 bg-blue-400/10"
              : "border-white/10 bg-white/[0.02] hover:border-white/15"
          }`}
        >
          <span className="flex items-center justify-center gap-1.5 text-caption text-white/25">
            <Clipboard className="h-3 w-3" />
            {isDragging ? "Drop image here" : "Paste or drop image"}
          </span>
        </div>
      )}

    </div>
  );

  return <>
    {attachmentList}
    {viewer && slides.length > 0 && (
      <ImageLightbox
        slides={slides}
        index={Math.min(viewer.index, slides.length - 1)}
        label={viewer.title}
        onClose={() => setViewer(null)}
      />
    )}
    {editable && editing && onTask.has(editing) && (
      <TaskAttachmentEditor
        key={editing}
        url={editing}
        label={imageLabels[editing]}
        onClose={() => setEditing(null)}
        onEdit={async (edit) => {
          if (!await onEdit(edit)) return false;
          const role = edit.labels?.[editing]?.role;
          if (role !== undefined) setOpenGroups((prev) => ({ ...prev, [role ?? "unsorted"]: true }));
          // The trigger unmounts when moved or removed. Leave focus in Attachments.
          if (role !== undefined || edit.remove) requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
          return true;
        }}
      />
    )}
  </>;
}
