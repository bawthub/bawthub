"use client";

import React from "react";
import { BrainCircuit } from "lucide-react";
import { SettingsSegmentRow } from "@/lib/ui";
import {
  REASONING_WINDOW_MODE_OPTIONS,
  useReasoningWindowMode,
} from "./reasoning/reasoningWindowMode";
import { useTouchDevice } from "./viewport/useTouchDevice";

// Touch has one consistent presentation (top drawer), so the picker collapses
// to a plain Show/Hide toggle — no draggable pop-out to configure.
const TOUCH_MODE_OPTIONS = [
  { value: "docked", label: "Show", title: "Show live reasoning at the top" },
  { value: "hidden", label: "Hide", title: "Hide the live reasoning drawer" },
] as const;

function ReasoningWindowModeControl(): React.ReactElement {
  const [mode, setMode] = useReasoningWindowMode();
  const isTouch = useTouchDevice();
  const options = isTouch ? TOUCH_MODE_OPTIONS : REASONING_WINDOW_MODE_OPTIONS;
  // On touch, anything that isn't "hidden" is presented as the single "Show" mode.
  const activeValue = isTouch && mode !== "hidden" ? "docked" : mode;

  return (
    <SettingsSegmentRow
      icon={BrainCircuit}
      label="Reasoning"
      options={options}
      value={activeValue}
      onChange={setMode}
    />
  );
}

export default React.memo(ReasoningWindowModeControl);
