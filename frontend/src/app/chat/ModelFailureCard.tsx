"use client";

import React from "react";
import { ChatModelSelect } from "./ChatModelSelect";

/** TASK-3843: the reply says why the model didn't answer; this is the way out. */
export default function ModelFailureCard({ botSlug }: { botSlug: string }): React.ReactElement {
  return (
    <ChatModelSelect
      botSlug={botSlug}
      label="Pick another model"
      className="mt-2 max-w-md rounded-xl border border-amber-400/25 bg-amber-400/[0.06]"
      rowClassName="min-h-11"
    />
  );
}
