"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import RetryButton from "@/app/(app)/(dashboard)/tasks/_components/RetryButton";
import Link from "@/lib/AppLink";
import { failureShownByCaller } from "@/lib/backgroundRequest";
import { useLiveRefresh } from "@/lib/notifications/liveRefresh";
import { TEXT_LINK } from "./styles";

/** One place a report can look, as the server's own report search sees it now. */
export interface ReportSource {
  id: string;
  label: string;
  /** `asked` is searched only when a question names it, which a report never does. */
  state: "used" | "off" | "asked" | "not_connected" | "refused";
  paid: boolean;
}

export interface SourceNote { text: string; warn?: boolean }

/** What a report made now would search, then what it wouldn't and why. */
export function sourceNotes(sources: ReportSource[]): { used: string; notes: SourceNote[] } {
  const names = (rows: ReportSource[]) => new Intl.ListFormat("en").format(rows.map((row) => row.label));
  const used = sources.filter((row) => row.state === "used");
  // It fills in when the others find nothing, even while switched off.
  const backup = used.length ? sources.filter((row) => row.state === "off" && row.id === "duckduckgo") : [];
  const lines: [string, ReportSource[], boolean?][] = [
    ["Key not accepted", sources.filter((row) => row.state === "refused"), true],
    ["Paid searches", used.filter((row) => row.paid)],
    ["Backup", backup],
    ["Not set up", sources.filter((row) => row.state === "not_connected")],
    ["Turned off", sources.filter((row) => row.state === "off" && !backup.includes(row))],
    ["Only when asked, so not in reports", sources.filter((row) => row.state === "asked")],
  ];
  return {
    used: used.length ? `${names(used)}.` : "none right now.",
    notes: lines.filter(([, rows]) => rows.length).map(([lead, rows, warn]) => ({ text: `${lead}: ${names(rows)}.`, warn })),
  };
}

async function readSources(signal: AbortSignal): Promise<ReportSource[]> {
  const response = await fetch("/api/chat/proxy/v1/topic-reports/topics/sources", failureShownByCaller({ cache: "no-store", signal }));
  const body = await response.json() as { sources?: ReportSource[] };
  if (!response.ok || !Array.isArray(body.sources)) throw new Error("no sources");
  return body.sources;
}

/** Says where a report will look before it runs. `link` is off where leaving the page would lose what was filled in. */
export default function ReportSources({ link = true }: { link?: boolean }) {
  const [sources, setSources] = useState<ReportSource[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const reading = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    reading.current?.abort();
    const mine = reading.current = new AbortController();
    try {
      const found = await readSources(mine.signal);
      if (mine.signal.aborted) return;
      setSources(found);
      setFailed(false);
    } catch {
      if (mine.signal.aborted) return;
      setFailed(true);
    }
    setLoading(false);
  }, []);
  useEffect(() => {
    void load();
    return () => reading.current?.abort();
  }, [load]);
  const again = () => { setLoading(true); void load(); };
  useLiveRefresh(again, {});

  if (failed) {
    return (
      <div className="flex flex-wrap items-center gap-x-2 text-caption leading-5 text-amber-100/85">
        <p role="status">Couldn’t check which sources this report will search.</p>
        <RetryButton onRetry={again} retrying={loading} label="Check the sources again" />
      </div>
    );
  }
  const said = sources && sourceNotes(sources);
  return (
    <div className="break-words text-caption leading-5 text-white/55">
      <p><b className="font-medium text-white/80">Sources for this report:</b> {said ? said.used : "checking…"}</p>
      {said && said.notes.length > 0 && (
        <p>{said.notes.map((note, index) => (
          <span key={note.text} className={note.warn ? "text-amber-100/85" : undefined}>{index > 0 && " "}{note.text}</span>
        ))}</p>
      )}
      {link ? <Link href="/settings/search" className={`inline-flex min-h-11 items-center ${TEXT_LINK}`}>Change sources in Settings › Search</Link>
        : <p>You can change these later in Settings › Search.</p>}
    </div>
  );
}
