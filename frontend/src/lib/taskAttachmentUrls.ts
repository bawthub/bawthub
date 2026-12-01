import type { ImageLabels } from "./taskImageLabels";

export function toAgentFetchableUrl(url: string, origin: string): string | null {
  if (!url.trim() || url.startsWith("blob:")) return null;
  try {
    return new URL(url, origin).toString();
  } catch {
    return null;
  }
}

/**
 * Bot-facing references are tool inputs, not browser download links. Keep
 * legacy absolute references intact too: attachment_get validates their host.
 * The optional origin remains for callers that also render browser task links.
 */
export function formatTaskAttachments(imageUrls: readonly string[], _origin?: string, labels: ImageLabels = {}): string {
  void _origin; // Browser origin must not be used to resolve a tool reference.
  if (imageUrls.length === 0) return "";

  const lines = imageUrls.map((url, index) => {
    const ref = url.trim();
    if (!ref) return `${index + 1}. (empty attachment reference; unavailable)`;
    if (ref.startsWith("blob:")) {
      return `${index + 1}. ${ref} (browser-local blob URL; not fetchable outside the tab that created it)`;
    }
    // TASK-2494: say what each image is for; unlabeled images are older, unsorted attachments.
    const label = labels[url];
    const role = label?.role ?? "unsorted";
    return `${index + 1}. ${ref} (${role}${label?.caption ? `: ${label.caption}` : ""})`;
  });

  return `## Attachments\n\nView images with attachment_get(ref=<listed reference>). Pass the reference unchanged; do not prepend a host. The tool validates legacy absolute URLs and reports unsupported references. Each image is marked requirement (what was asked for), result (current evidence), history (earlier results) or unsorted (purpose not recorded).\n\n${lines.join("\n")}`;
}
