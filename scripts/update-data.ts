/**
 * Data update orchestrator — fetches all metrics from live APIs and writes to /data/*.json
 *
 * Usage: pnpm tsx scripts/update-data.ts
 *
 * Sources:
 *   - RBA: cash-rate (Cash Rate Target page + F1.1 interbank rate before 1990), aud-usd (F11)
 *   - World Bank API: (none)
 *   - ABS SDMX API: gdp (ANA_AGG), unemployment (LF), underemployment (LF_UNDER), wages (WPI), cpi (CPI), household-spending (HSI_M), job-vacancies (JV), building-approvals (BA_GCCSA), dwelling-completions (BUILDING_ACTIVITY)
 *   - ABS GFS XLSX: fiscal-balance (cat. 5519.0)
 */

import { writeFileSync, readFileSync } from "fs";
import { join } from "path";
import type { MetricData } from "~/types/metrics";

import { fetchCashRate, fetchAudUsd } from "./sources/rba-csv";
import { fetchGdp, fetchGdpPerCapita, fetchProductivity, fetchTrade, fetchUnemployment, fetchUnderemployment, fetchWages, fetchCpi, fetchQuarterlyCpi, fetchHouseholdSpending, fetchJobVacancies, fetchBuildingApprovals, fetchDwellingCompletions } from "./sources/abs-api";
import { fetchFiscalBalance } from "./sources/abs-gfs";
import { isExpectedAbsOutage } from "./sources/abs-outage";
import { computeRealWages } from "./sources/derived";

const DATA_DIR = join(process.cwd(), "data", "au");

function write(metric: MetricData) {
  const path = join(DATA_DIR, `${metric.id}.json`);
  writeFileSync(path, JSON.stringify(metric, null, 2) + "\n");
  console.log(
    `  ✓ ${metric.id}: ${metric.currentValue} ${metric.unit} (${metric.health}) — ${metric.series.length} data points`,
  );
}

function keep(id: string, reason: string) {
  console.log(`  ~ ${id}: skipped — ${reason}`);
}

const failures: string[] = [];
const outages: string[] = [];

function recordFailure(name: string, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  if (isExpectedAbsOutage(err)) {
    keep(name, message);
    outages.push(name);
    return;
  }
  console.error(`  ✗ ${name}: ${message}`);
  console.error(`    Existing data retained.`);
  failures.push(name);
}

async function run(
  name: string,
  fetcher: () => Promise<MetricData>,
): Promise<void> {
  try {
    const data = await fetcher();
    write(data);
  } catch (err) {
    recordFailure(name, err);
  }
}

async function main() {
  console.log("Updating economy dashboard data...\n");

  await Promise.all([
    run("cash-rate", fetchCashRate),
    run("aud-usd", fetchAudUsd),
    run("gdp", fetchGdp),
    run("gdp-per-capita", fetchGdpPerCapita),
    run("productivity", fetchProductivity),
    run("trade", fetchTrade),
    run("unemployment", fetchUnemployment),
    run("underemployment", fetchUnderemployment),
    run("wages", fetchWages),
    run("cpi", fetchCpi),
    run("household-spending", fetchHouseholdSpending),
    run("job-vacancies", fetchJobVacancies),
    run("building-approvals", fetchBuildingApprovals),
    run("dwelling-completions", fetchDwellingCompletions),
    run("fiscal-balance", fetchFiscalBalance),
  ]);

  // Derived metrics (depend on fetched data above)
  try {
    const wages: MetricData = JSON.parse(readFileSync(join(DATA_DIR, "wages.json"), "utf-8"));
    const cpi = await fetchQuarterlyCpi();
    write(computeRealWages(wages, cpi, "au"));
  } catch (err) {
    recordFailure("real-wages", err);
  }

  if (outages.length > 0) {
    // "::warning::" shows up as an annotation on the GitHub Actions run.
    console.log(`\n::warning::ABS is offline; ${outages.length} metric(s) kept existing data: ${outages.join(", ")}`);
  }

  if (failures.length > 0) {
    console.error(`\n${failures.length} metric(s) failed: ${failures.join(", ")}`);
    process.exitCode = 1;
    return;
  }

  console.log("\nDone.");
}

main().catch((err) => {
  console.error("Fatal:", err);
  process.exit(1);
});
