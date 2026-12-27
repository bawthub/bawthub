"use client";

import type { StepType } from "@/lib/wire/tasks";
import {
  FileText,
  FilePen,
  FilePlus,
  FileX,
  Terminal,
  Search,
  MessageCircleQuestion,
  ClipboardCheck,
  Lightbulb,
} from "lucide-react";

const TYPE_CONFIG: Record<StepType, { icon: typeof FileText; label: string }> = {
  PLAN: { icon: Lightbulb, label: "Plan" },
  READ_FILE: { icon: FileText, label: "Read File" },
  EDIT_FILE: { icon: FilePen, label: "Edit File" },
  CREATE_FILE: { icon: FilePlus, label: "Create File" },
  DELETE_FILE: { icon: FileX, label: "Delete File" },
  RUN_COMMAND: { icon: Terminal, label: "Run Command" },
  SEARCH: { icon: Search, label: "Search" },
  ASK_USER: { icon: MessageCircleQuestion, label: "Ask User" },
  REVIEW: { icon: ClipboardCheck, label: "Review" },
};

export default function StepTypeIcon({
  type,
  size = 14,
  className = "",
}: {
  type: StepType;
  size?: number;
  className?: string;
}) {
  const config = TYPE_CONFIG[type] ?? TYPE_CONFIG.PLAN;
  const Icon = config.icon;
  return <Icon size={size} className={`text-white/50 shrink-0 ${className}`} aria-label={config.label} />;
}
