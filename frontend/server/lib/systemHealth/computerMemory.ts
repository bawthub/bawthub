/** Whether this computer is so short of memory that its own checks can't be trusted. */
import { readFileSync } from "node:fs";
import { freemem, totalmem } from "node:os";

/** Share of memory left, below which programs wait on the disk instead of running. */
const LEAST_FREE = 0.05;
/** Percent of the last 10 or 60 seconds in which everything stood still for memory. */
const MOST_STALLED = 10;

/** `pressure` is Linux's /proc/pressure/memory, empty where there is none. */
export function memoryStarved(freeShare: number, pressure: string): boolean {
  if (freeShare < LEAST_FREE) return true;
  // The last minute counts too: a check that timed out may be read just after it ends.
  const full = /^full avg10=([\d.]+) avg60=([\d.]+)/m.exec(pressure);
  return full !== null && Math.max(Number(full[1]), Number(full[2])) >= MOST_STALLED;
}

export function computerStarved(): boolean {
  let pressure = "";
  try { pressure = readFileSync("/proc/pressure/memory", "utf8"); } catch { /* Not Linux, or switched off. */ }
  // On Linux Node reads MemAvailable here, so memory the disk cache can give back counts as free.
  return memoryStarved(freemem() / totalmem(), pressure);
}
