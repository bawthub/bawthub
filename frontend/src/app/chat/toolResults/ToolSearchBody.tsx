"use client";

/** Readable body for ToolSearch (TASK-1926): the tools made callable, as compact chips. */

import React from "react";
import type { ToolResultBodyProps } from "./bodyProps";
import { ParsedResultBody } from "./ResultBodyParts";
import { keywordQuery, missingSelections, parseToolSearch, type ToolSearchResult } from "./toolSearchResults";

export function ToolSearchBody(props: ToolResultBodyProps) {
  const query = keywordQuery(props.call.arguments);
  const notes = (result: ToolSearchResult) => {
    const missing = missingSelections(props.call.arguments, result);
    return missing.length ? [`Not found: ${missing.join(", ")}`] : [];
  };
  return (
    <ParsedResultBody {...props} parse={parseToolSearch} notes={notes}>
      {({ tools }) => tools.length === 0
        ? <p className="text-caption text-white/60" data-tool-search-empty="1">
            No tools matched{query ? <> “<span className="text-white/80">{query}</span>”</> : null}.
          </p>
        : (
          <div className="min-w-0 space-y-1" data-tool-search="1">
            <p className="text-caption text-white/50">
              Available to call (loaded, not run){query ? <> · search “<span className="text-white/75">{query}</span>”</> : null}
            </p>
            <ul className="flex min-w-0 flex-wrap gap-1" aria-label="Loaded tools">
              {tools.map((tool) => (
                <li key={tool.id} title={tool.id} data-tool-search-match={tool.id}
                  className="inline-flex min-w-0 max-w-full items-baseline gap-1 rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-caption">
                  <span className="truncate font-medium text-white/85">{tool.label}</span>
                  {tool.namespace && <span className="shrink-0 text-white/40">{tool.namespace}</span>}
                </li>
              ))}
            </ul>
          </div>
        )}
    </ParsedResultBody>
  );
}
