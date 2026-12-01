"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AuditionSource } from "./audition";
import type { VoiceAudition } from "./useVoiceAudition";

interface ScanRow { key: string; audition: AuditionSource }

/**
 * Scan (TASK-1797): play each listed voice in turn and advance on its own, so the
 * user can listen down the list and stop on the one he wants. The selected
 * row stays selected after Stop; the next Scan resumes after it. A row whose
 * preview fails keeps its error and the scan moves on; any other stop (Stop,
 * or tapping a row's own play) ends the scan.
 */
export function useVoiceScan(audition: VoiceAudition, rows: ScanRow[], text: string) {
  const [scanning, setScanning] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const rowsRef = useRef(rows);
  const textRef = useRef(text);
  useLayoutEffect(() => {
    rowsRef.current = rows;
    textRef.current = text;
  }, [rows, text]);
  const runRef = useRef(0);
  const selectedRef = useRef<string | null>(null);

  const select = useCallback((key: string | null) => {
    selectedRef.current = key;
    setSelectedKey(key);
  }, []);

  const stopScan = useCallback(() => {
    runRef.current += 1;
    setScanning(false);
    audition.stop();
  }, [audition]);

  const startScan = useCallback(async () => {
    const run = ++runRef.current;
    setScanning(true);
    const startAt = rowsRef.current.findIndex((r) => r.key === selectedRef.current) + 1;
    let next = startAt >= rowsRef.current.length ? 0 : startAt;
    while (runRef.current === run && next < rowsRef.current.length) {
      const row = rowsRef.current[next];
      select(row.key);
      const outcome = await audition.play(row.audition, textRef.current);
      if (runRef.current !== run || outcome === "stopped") break;
      // The list may have been re-filtered while this one played.
      next = rowsRef.current.findIndex((r) => r.key === row.key) + 1 || next + 1;
    }
    if (runRef.current === run) setScanning(false);
  }, [audition, select]);

  useEffect(() => () => { runRef.current += 1; }, []);

  return { scanning, selectedKey, select, startScan, stopScan };
}
