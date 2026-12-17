export type HealthStatus = "green" | "yellow" | "red";
export type ChartType = "line" | "bar" | "step" | "area";
export type TrendDirection = "up" | "down" | "neutral";
export type TrendPolarity = "positive" | "negative" | "neutral";
export type TrendSentiment = "good" | "bad" | "neutral";

export interface MetricSeries {
  date: string;
  value: number;
}

// A stretch of a series that comes from one source series. Metrics joined from
// more than one series list each part, oldest first.
export interface MetricSegment {
  start: string; // first date in the segment (YYYY-MM-DD)
  end: string; // last date in the segment
  label: string; // series name, e.g. "Cash rate target"
  definition: string; // what the values are and where they come from
}

export interface MetricData {
  id: string;
  name: string;
  lastUpdated: string;
  nextExpectedUpdate: string | null;
  source: string;
  unit: string;
  frequency: string;
  currentValue: number;
  previousValue: number;
  health: HealthStatus;
  series: MetricSeries[];
  segments?: MetricSegment[];
}
