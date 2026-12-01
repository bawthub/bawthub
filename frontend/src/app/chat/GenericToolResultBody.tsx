"use client";

import React, { useContext } from "react";
import JsonTree from "../tools/JsonTree";
import { ToolResultWrapContext } from "./toolResultWrapContext";
import HighlightedCode from "./HighlightedCode";

const MONO =
  "font-[family-name:'SF_Mono','Fira_Code','Cascadia_Code','JetBrains_Mono','Consolas',monospace]";

interface GenericToolResultBodyProps {
  value: unknown;
  text: string;
  structured: boolean;
  expanded: boolean;
  wide: boolean;
  header?: React.ReactNode;
  /** Plain-text mode only: hljs language for coloring (TASK-2085 Raw). Text stays byte-exact. */
  language?: string;
}

export default function GenericToolResultBody({
  value,
  text,
  structured,
  expanded,
  wide,
  header,
  language,
}: GenericToolResultBodyProps) {
  const wrap = useContext(ToolResultWrapContext);
  return (
    <>
      {structured ? (
        <div
          className={`min-h-0 overflow-auto scrollbar-hide ${wide ? "flex-1" : ""}`}
          style={expanded ? undefined : { maxHeight: "30vh" }}
        >
          <JsonTree
            value={value}
            collapsed={expanded ? 1 : 2}
            showExpandControls={expanded}
            compactMobileControls
            header={header}
            shortenTextAfterLength={expanded ? 0 : 140}
          />
        </div>
      ) : (
        <pre
          className={`${wrap ? "overflow-x-hidden whitespace-pre-wrap break-words [overflow-wrap:anywhere]" : "overflow-x-auto whitespace-pre"} text-tool leading-[1.55] text-white/75 scrollbar-hide ${wide ? "min-h-0 flex-1" : ""} ${MONO}`}
          style={expanded ? undefined : { maxHeight: "30vh" }}
        >
          {language ? <HighlightedCode code={text} language={language} /> : text}
        </pre>
      )}
    </>
  );
}
