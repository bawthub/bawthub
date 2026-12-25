"use client";

import { useSelectedBot } from "@/app/useSelectedBot";
import { useImageAttachments } from "@/app/chat/useImageAttachments";
import { useSharedImageIntake } from "@/app/chat/sharedImages";

/**
 * TASK-2778: images shared from the OS share sheet land in this bot's composer
 * (attachments live in the per-bot store the composer reads).
 */
export default function RouteSharedImages() {
  const { addFiles } = useImageAttachments(useSelectedBot() ?? "", { allowFiles: true });
  useSharedImageIntake(addFiles);
  return null;
}
