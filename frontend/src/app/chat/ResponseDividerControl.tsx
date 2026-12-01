"use client";

import React from "react";
import { SeparatorHorizontal } from "lucide-react";
import { SettingsSegmentRow } from "@/lib/ui";
import { RESPONSE_DIVIDER_OPTIONS, useResponseDividerMode } from "./activity/responseDividerVisibility";

/** TASK-2124: Show/Hide for the per-call dividers between tool cards. */
function ResponseDividerControl(): React.ReactElement {
  const [mode, setMode] = useResponseDividerMode();
  return (
    <SettingsSegmentRow
      icon={SeparatorHorizontal}
      label="Dividers"
      options={RESPONSE_DIVIDER_OPTIONS}
      value={mode}
      onChange={setMode}
    />
  );
}

export default React.memo(ResponseDividerControl);
