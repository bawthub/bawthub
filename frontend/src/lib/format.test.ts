import assert from "node:assert/strict";
import test from "node:test";
import { formatBytes, formatClock, formatDownloadBytes, formatSeconds, formatTokens, formatWorkTime } from "./format";

const labels = (format: (value: number) => string, values: number[]) => values.map((value) => format(value));

test("a value that rounds up to the next unit moves to it", () => {
  assert.deepEqual(labels(formatSeconds, [59.4, 59.6, 119.6, 125]), ["59s", "1m", "2m", "2m 5s"]);
  assert.deepEqual(labels(formatTokens, [999, 88_940, 999_949, 999_999, 1_200_000]), ["999", "88.9k", "999.9k", "1.00M", "1.20M"]);
  assert.deepEqual(labels(formatBytes, [512, 2048, 1024 ** 2 - 1, 1024 ** 3 - 1, 5 * 1024 ** 4]), ["512 B", "2.0 KB", "1.0 MB", "1.0 GB", "5120.0 GB"]);
  assert.deepEqual(labels(formatDownloadBytes, [-1, 850_000, 999_900, 91_000_000, 999_900_000, 23_500_000_000]), ["0 KB", "850 KB", "1 MB", "91 MB", "1.0 GB", "23.5 GB"]);
});

test("token labels drop decimals once the figure is wide enough", () => {
  const short = (value: number) => formatTokens(value, { m: 1, whole: 10 });
  assert.deepEqual(labels(short, [950, 1500, 9_990, 40_000, 999_999, 1_100_000, 12_500_000]), ["950", "1.5k", "10k", "40k", "1.0M", "1.1M", "13M"]);
});

test("clocks run past an hour in minutes unless asked for hours", () => {
  assert.deepEqual(labels(formatClock, [-3, 47.9, 3605]), ["0:00", "0:47", "60:05"]);
  assert.equal(formatClock(3605, { hours: true }), "1:00:05");
  assert.equal(formatClock(3599, { hours: true }), "59:59");
});

test("sizes, tokens and work time without a value say so", () => {
  assert.equal(formatTokens(Number.NaN), "—");
  assert.equal(formatBytes(Number.NaN), "—");
  assert.equal(formatWorkTime(null), "Unavailable");
  assert.equal(formatWorkTime(185 * 60_000), "3h 5m");
});
