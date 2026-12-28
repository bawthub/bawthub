"use client";
import { useContext } from "react";
import { isWritingArgs, type ToolActivityCall } from "../activity/agentActivity";
import { asRecord, str, shellCommandText } from "../toolMeta";
import HighlightedCode from "../HighlightedCode";
import { ToolRequest, ToolResponse, ToolResponseLabel } from "../toolResults/ToolRequestResponse";
import { RawToggle } from "../toolResults/ToolResultParts";
import { MONO, BLOCK_BG, OPEN_TEXT_MAX_H, PaneLabel, ResponsiveSplitPane, WrapContext, WrapPre, commandOverflowClass, commandWhitespaceClass } from "./ToolBodyLayout";
import { useToolFullView } from "../toolFullView";

export function BashBody({ call, expanded = false }: { call: ToolActivityCall; expanded?: boolean }) {
  const wrap = useContext(WrapContext);
  const full = useToolFullView();
  const args = asRecord(call.arguments);
  // Canonicalize only the display/copy command. Request and Raw retain the
  // supplied arguments, including any shell wrapper and description.
  const command = shellCommandText(args);
  const result = str(call.result);
  const hasOutput = call.result != null && result !== "";
  // No line clamp: TASK-1867 requires every multiline command line, even in
  // Med. Opened, a long command scrolls inside its pane. Omitting redundant
  // command/output pills leaves Response visible within the outer 160px preview
  // for the ordinary three-line case.
  const commandPane = (wide: boolean) => (
    <div className={`min-w-0 overflow-hidden rounded-md border border-cyan-500/20 ${BLOCK_BG} ${wide ? "flex h-full flex-col" : ""}`}>
      {/* Commands always wrap on desktop; on a phone they follow the wrap setting. */}
      <pre className={`${commandOverflowClass(wrap)} flex items-baseline px-2.5 text-tool leading-[1.5] text-cyan-100 ${expanded && !full ? `${OPEN_TEXT_MAX_H} overflow-y-auto scrollbar-thin` : "scrollbar-hide"} ${wide ? "flex-1" : ""} ${MONO}`}>
        <span className="text-cyan-500/60 shrink-0 select-none">$&nbsp;</span>
        <span className={`min-w-0 flex-1 ${commandWhitespaceClass(wrap)}`}>
          <HighlightedCode code={command} language="bash" drafting={isWritingArgs(call)} />
        </span>
      </pre>
    </div>
  );
  // TASK-1979: labelled Command / Output panes (the header copies both, TASK-3199).
  const commandLabel = <PaneLabel title="Command" />;

  return (
    <div className="min-w-0 space-y-0.5">
      <ResponsiveSplitPane
        split={hasOutput}
        // Wide split: the command pane is the request (TASK-1937), so the
        // collapsed generic Request row would repeat it (TASK-1977). Stacked
        // shows the Request row last, after the output (TASK-2057).
        leftLabel={(wide) => wide ? commandLabel : null}
        left={(wide) => wide ? commandPane(true) : (
          <div className="min-w-0 space-y-0.5">
            {commandLabel}
            {commandPane(false)}
          </div>
        )}
        stackedFooter={<ToolRequest args={call.arguments} />}
        rightLabel={<ToolResponseLabel call={call} title="Output" />}
        right={(wide) => (
          <ToolResponse call={call} label={false} fill={wide}>
            {hasOutput ? (
              <div className={`min-w-0 overflow-hidden rounded-md border border-white/[0.06] ${BLOCK_BG} ${wide ? "flex min-h-0 flex-1 flex-col" : ""}`}>
                <WrapPre
                  className={`px-2 py-0.5 text-tool leading-[1.5] text-white/80 scrollbar-hide ${wide ? "min-h-0 flex-1" : ""} ${MONO}`}
                  style={expanded ? undefined : { maxHeight: "12rem" }}
                >
                  <HighlightedCode code={result} autoDetect />
                </WrapPre>
              </div>
            ) : undefined}
          </ToolResponse>
        )}
      />
      <RawToggle result={call.launchResult ?? call.result} args={call.arguments} expanded={expanded} />
    </div>
  );
}
