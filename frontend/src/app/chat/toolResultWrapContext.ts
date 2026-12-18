"use client";

// TASK-3396: one wrap value per card. Result renderers read the same context
// the card's wrap toggle sets, so no body can follow a different value.
export { WrapContext as ToolResultWrapContext } from "./toolBodies/ToolBodyLayout";
