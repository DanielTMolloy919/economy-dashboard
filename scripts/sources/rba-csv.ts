import { parse } from "node-html-parser";
import { getHealthStatus, getHealthThresholds } from "~/config/health-thresholds";
import type { MetricData, MetricSegment, MetricSeries } from "~/types/metrics";
import { nextAbsUpdate, nextRbaMeetingDate } from "./next-update";

const auThresholds = getHealthThresholds("au");

const RBA_BASE = "https://www.rba.gov.au/statistics/tables/csv";

async function fetchCsv(table: string): Promise<string[][]> {
  const res = await fetch(`${RBA_BASE}/${table}-data.csv`);
  if (!res.ok) throw new Error(`RBA ${table} fetch failed: ${res.status}`);
  const text = await res.text();
  return text
    .split("\n")
    .map((row) =>
      row.split(",").map((cell) => cell.trim().replace(/^"|"$/g, "")),
    );
}

// RBA CSVs: row 0 = sheet title, row 1 = column names, rows 2-4 = metadata, data starts at row 5
function parseRbaDate(dateStr: string): string | null {
  const match = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(dateStr.trim());
  if (!match) return null;
  const months: Record<string, string> = {
    Jan: "01", Feb: "02", Mar: "03", Apr: "04",
    May: "05", Jun: "06", Jul: "07", Aug: "08",
    Sep: "09", Oct: "10", Nov: "11", Dec: "12",
  };
  const [, , mon, year] = match;
  const m = months[mon!];
  if (!m) return null;
  return `${year}-${m}-01`;
}

// Parse "18 Mar 2026" → "2026-03-18"
function parseRbaDecisionDate(dateStr: string): string | null {
  const match = /^(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})$/.exec(dateStr.trim());
  if (!match) return null;
  const months: Record<string, string> = {
    Jan: "01", Feb: "02", Mar: "03", Apr: "04",
    May: "05", Jun: "06", Jul: "07", Aug: "08",
    Sep: "09", Oct: "10", Nov: "11", Dec: "12",
  };
  const [, day, mon, year] = match;
  const m = months[mon!];
  if (!m) return null;
  return `${year}-${m}-${day!.padStart(2, "0")}`;
}

function extractColumn(
  rows: string[][],
  colName: string,
): { date: string; value: number }[] {
  const headers = rows[1] ?? []; // row 0 is sheet title, row 1 is column names
  const colIdx = headers.findIndex((h) =>
    h.toLowerCase().includes(colName.toLowerCase()),
  );
  if (colIdx === -1) throw new Error(`Column "${colName}" not found in CSV`);

  const points: { date: string; value: number }[] = [];
  for (let i = 5; i < rows.length; i++) { // data starts at row 5
    const row = rows[i] ?? [];
    if (!row[0]) continue;
    const date = parseRbaDate(row[0]);
    if (!date) continue;
    const raw = row[colIdx] ?? "";
    const value = parseFloat(raw);
    if (!isNaN(value)) points.push({ date, value });
  }
  return points;
}

// Deduplicate daily data to monthly — keep last value per month
function toMonthly(
  points: { date: string; value: number }[],
): MetricSeries[] {
  const map = new Map<string, number>();
  for (const { date, value } of points) {
    map.set(date.slice(0, 7), value);
  }
  return Array.from(map.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, value]) => ({ date: `${month}-01`, value }));
}

// Rate cells are a single rate ("4.85") or, Jan–Jul 1990, a target range
// ("17.00 to 17.50"). A range is stored as its midpoint.
function parseRateCell(text: string): number | null {
  const nums = text.split(/\s+to\s+/).map((t) => parseFloat(t));
  if (nums.length === 0 || nums.some(isNaN)) return null;
  const mid = nums.reduce((a, b) => a + b, 0) / nums.length;
  return Math.round(mid * 1000) / 1000;
}

// Scrape the cash rate decisions table from the RBA statistics page.
// Primary selector: table#datatable (stable id used by RBA for years).
// Fallback: any table whose header row contains "Effective Date" and "Cash rate".
// Each tbody row: th[scope=row]=date, td[0]=change, td[1]=rate.
async function scrapeDecisionsTable(): Promise<MetricSeries[]> {
  const res = await fetch("https://www.rba.gov.au/statistics/cash-rate/");
  if (!res.ok) throw new Error(`RBA cash rate page fetch failed: ${res.status}`);
  const html = await res.text();
  const root = parse(html);

  // Primary: find by id
  let table = root.querySelector("table#datatable");

  // Fallback: find by header content
  if (!table) {
    for (const t of root.querySelectorAll("table")) {
      const headerText = t.querySelector("thead")?.text ?? "";
      if (
        headerText.toLowerCase().includes("effective date") &&
        headerText.toLowerCase().includes("cash rate")
      ) {
        table = t;
        break;
      }
    }
  }

  if (!table) throw new Error("Could not find cash rate decisions table in RBA page");

  const points: MetricSeries[] = [];

  for (const row of table.querySelectorAll("tbody tr")) {
    // Date is in a th[scope=row], rate is in the 2nd td (index 1)
    const dateCell = row.querySelector("th[scope=row]") ?? row.querySelector("th");
    const tds = row.querySelectorAll("td");

    if (!dateCell || tds.length < 2) continue;

    const date = parseRbaDecisionDate(dateCell.text.trim());
    // td[0]=change, td[1]=rate — skip the links td (class="links")
    const rateTd = tds.find((td) => !td.classNames.includes("links") && tds.indexOf(td) === 1)
      ?? tds[1];
    if (!date || !rateTd) continue;

    const value = parseRateCell(rateTd.text);
    if (value !== null) points.push({ date, value });
  }

  if (points.length === 0) throw new Error("No data rows parsed from cash rate table");

  // Table is newest-first; reverse to chronological order
  points.reverse();
  return points;
}

// F1.1 (monthly) dates rows "31/05/1976". Returns the first of that month.
function parseRbaMonthEnd(dateStr: string): string | null {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(dateStr.trim());
  if (!match) return null;
  return `${match[3]}-${match[2]}-01`;
}

// One column of F1.1, by exact title (several F1.1 titles contain
// "Interbank Overnight Cash Rate").
async function fetchF11Monthly(title: string): Promise<MetricSeries[]> {
  const rows = await fetchCsv("f1.1");
  const colIdx = (rows[1] ?? []).findIndex((h) => h === title);
  if (colIdx === -1) throw new Error(`Column "${title}" not found in F1.1`);
  const points: MetricSeries[] = [];
  for (const row of rows) {
    const date = parseRbaMonthEnd(row[0] ?? "");
    const value = parseFloat(row[colIdx] ?? "");
    if (date && !isNaN(value)) points.push({ date, value });
  }
  return points;
}

const DEFINITIONS = {
  interbank:
    "Interbank overnight cash rate, monthly average, dated the first of the month. Before July 1998 the RBA compiles this series from the 11am call rate. RBA table F1.1, series FIRMMCRI.",
  targetDecisions:
    "Cash rate target, dated at each Board decision. Entries from 23 Jan to 4 Jul 1990 are target ranges (e.g. 17.00 to 17.50%); the midpoint is shown. RBA Cash Rate Target page.",
  targetMonthly:
    "Cash rate target, monthly average, dated the first of the month. RBA table F1.1, series FIRMMCRT.",
};

// The RBA first announced a cash rate target in January 1990. Before that the
// series is the interbank overnight cash rate (a market rate), so the chart
// covers the 1980s. The two are joined at the first target date.
export async function fetchCashRate(): Promise<MetricData> {
  // Primary: scrape the RBA decisions page — updates same day as each decision.
  // Fallback: F1.1 monthly average of the target (published with a lag).
  let target: MetricSeries[];
  let targetDefinition: string;
  try {
    target = await scrapeDecisionsTable();
    targetDefinition = DEFINITIONS.targetDecisions;
    console.log(`    (cash rate: scraped ${target.length} decisions from RBA page)`);
  } catch (scrapeErr) {
    console.warn(`    (cash rate: page scrape failed — ${String(scrapeErr)}; falling back to F1.1 CSV)`);
    target = await fetchF11Monthly("Cash Rate Target");
    targetDefinition = DEFINITIONS.targetMonthly;
  }

  // Older months: the interbank rate for every month before the target starts.
  const firstTargetMonth = target[0]!.date.slice(0, 7);
  const interbank = (await fetchF11Monthly("Interbank Overnight Cash Rate")).filter(
    (p) => p.date.slice(0, 7) < firstTargetMonth,
  );

  const series = [...interbank, ...target];
  const segments: MetricSegment[] = [];
  if (interbank.length > 0) {
    segments.push({
      start: interbank[0]!.date,
      end: interbank.at(-1)!.date,
      label: "Interbank overnight cash rate",
      definition: DEFINITIONS.interbank,
    });
  }
  segments.push({
    start: target[0]!.date,
    end: target.at(-1)!.date,
    label: "Cash rate target",
    definition: targetDefinition,
  });

  const currentValue = series.at(-1)!.value;
  const previousValue = series.at(-2)!.value;
  const lastUpdated = series.at(-1)!.date;
  const nextExpectedUpdate = await nextRbaMeetingDate().catch(() => null);
  return {
    id: "cash-rate",
    name: "Cash Rate",
    lastUpdated,
    nextExpectedUpdate,
    source: "RBA",
    unit: "%",
    frequency: "~8x/year",
    currentValue,
    previousValue,
    health: getHealthStatus(auThresholds, "cash-rate", currentValue),
    series,
    segments,
  };
}

export async function fetchAudUsd(): Promise<MetricData> {
  const rows = await fetchCsv("f11");
  // Column header is "A$1=USD"
  const points = extractColumn(rows, "A$1=USD");
  const series = points.filter((p) => p.date >= "2010-01-01");
  const toMonthlyFiltered = toMonthly(
    series.map((p) => ({ date: p.date, value: p.value }))
  ).filter((p) => p.date >= "2010-01-01");
  const currentValue = toMonthlyFiltered.at(-1)!.value;
  const previousValue = toMonthlyFiltered.at(-2)!.value;
  const lastUpdated = toMonthlyFiltered.at(-1)!.date;
  return {
    id: "aud-usd",
    name: "AUD/USD",
    lastUpdated,
    nextExpectedUpdate: nextAbsUpdate(lastUpdated, "monthly"),
    source: "RBA",
    unit: "USD",
    frequency: "Monthly",
    currentValue,
    previousValue,
    health: getHealthStatus(auThresholds, "aud-usd", currentValue),
    series: toMonthlyFiltered,
  };
}
