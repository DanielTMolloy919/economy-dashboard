"use client";
import { useCallback, useEffect, useState } from "react";
import { Tabs, TabsList, TabsTrigger } from "~/components/ui/tabs";

export const TIME_RANGES = ["1Y", "3Y", "5Y", "10Y", "20Y", "all"] as const;
export type TimeRange = (typeof TIME_RANGES)[number];

const STORAGE_KEY = "time-range";
const URL_PARAM = "range";

function parseRange(value: string | null | undefined): TimeRange | null {
  if (!value) return null;
  return TIME_RANGES.find((r) => r.toLowerCase() === value.toLowerCase()) ?? null;
}

// Keep the points on or after the start of the range ("all" keeps everything).
export function filterByRange<T extends { date: string }>(points: T[], range: TimeRange): T[] {
  if (range === "all") return points;
  const cutoff = new Date();
  cutoff.setFullYear(cutoff.getFullYear() - Number(range.slice(0, -1)));
  return points.filter((p) => new Date(p.date) >= cutoff);
}

// The selected range, remembered in localStorage and mirrored in ?range= so a
// link opens on the same view. A ?range= in the URL wins over the stored choice.
// The first render is always "all" so the server and client HTML match.
export function useTimeRange(): [TimeRange, (range: TimeRange) => void] {
  const [range, setRangeState] = useState<TimeRange>("all");

  useEffect(() => {
    let stored: string | null = null;
    try {
      stored = localStorage.getItem(STORAGE_KEY);
    } catch {
      // Storage blocked: fall back to the URL or the default.
    }
    const initial =
      parseRange(new URLSearchParams(window.location.search).get(URL_PARAM)) ??
      parseRange(stored) ??
      "all";
    setRangeState(initial);
    syncUrl(initial);
  }, []);

  const setRange = useCallback((next: TimeRange) => {
    setRangeState(next);
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Storage blocked: the choice lasts for this page only.
    }
    syncUrl(next);
  }, []);

  return [range, setRange];
}

function syncUrl(range: TimeRange) {
  const url = new URL(window.location.href);
  if (range === "all") url.searchParams.delete(URL_PARAM);
  else url.searchParams.set(URL_PARAM, range);
  window.history.replaceState(window.history.state, "", url);
}

export function TimeRangeTabs({
  value,
  onChange,
}: {
  value: TimeRange;
  onChange: (range: TimeRange) => void;
}) {
  return (
    <Tabs value={value} onValueChange={(v) => onChange(v as TimeRange)}>
      <TabsList>
        {TIME_RANGES.map((r) => (
          <TabsTrigger key={r} value={r}>
            {r === "all" ? "All" : r}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
