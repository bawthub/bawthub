"use client";

import { useId } from "react";
import DiffOverlay from "./DiffOverlay";
import FullFileViewer from "./FullFileViewer";
import type { FullFileSource } from "./fullFileSource";

export default function FullFileModal({ source, onClose }: { source: FullFileSource; onClose: () => void }) {
  const titleId = useId();
  return <DiffOverlay titleId={titleId} onClose={onClose}>
    <FullFileViewer source={source} titleId={titleId} onClose={onClose} />
  </DiffOverlay>;
}
