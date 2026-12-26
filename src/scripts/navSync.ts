/**
 * NAV history sync: daily NAVs for every fund in funds.json, reduced to rolling
 * returns, drawdown, volatility and benchmark capture. Also covers direct plans
 * that no longer exist, so survivorship can be measured instead of assumed.
 *
 *   pnpm sync:nav              full run, ~2,200 requests, about 8 minutes
 *   pnpm sync:nav --limit 50   sample; prints the result and writes nothing
 *
 * Writes public/data/nav-metrics.json and public/data/closed-funds.json. Run
 * `pnpm sync:amfi` first: benchmark capture needs the tracker codes it records,
 * and is simply absent without them.
 *
 * Source: mfapi.in, which republishes AMFI's NAV history per scheme code in one
 * request. Checked against AMFI's own API on 1,234 days of one scheme with no
 * differences. AMFI's per-scheme endpoint is the fallback if mfapi disappears
 * (`/api/nav-history?query_type=historical_period`, under 5 years per call and
 * ~20 s each, which is why it is not the default).
 */

import fs from 'fs/promises';
import path from 'path';
import { parseCsv } from '@/utils/csv';
import {
  captureRatios,
  cleanNavSeries,
  computeNavMetrics,
  monthlyReturns,
  type NavPoint,
} from '@/utils/navMetrics';
import { DATASET_PATH, isFundDataset } from '@/types/dataset';
import {
  AMFI_PATH,
  CLOSED_FUNDS_PATH,
  NAV_METRICS_PATH,
  type AmfiDataset,
  type ClosedFund,
  type ClosedFundsDataset,
  type NavMetrics,
  type NavMetricsDataset,
} from '@/types/enrichment';

const MFAPI = 'https://api.mfapi.in/mf';
/** The snapshot `inceptionDates.ts` already depends on; it also lists dead schemes. */
const SCHEME_SNAPSHOT = 'https://api.tigzig.com/mf/v1/download?format=latest';

/** Raw histories, so a re-run after a partial failure does not re-download. */
const CACHE_DIR = path.resolve(process.cwd(), 'node_modules/.cache/nav-history');
const CACHE_MAX_AGE_MS = 20 * 60 * 60 * 1000;

/**
 * About 6 requests a second. mfapi says it has no rate limit, but at ~17 a
 * second it answered 429 after roughly 1,000 requests and failed 16% of a run.
 */
const CONCURRENCY = 2;
const PAUSE_MS = 250;
const RETRY_WAITS_MS = [5_000, 20_000, 60_000];
/** Every scheme code in the universe resolved on mfapi when measured. */
const MIN_COVERAGE = 0.95;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const publicFile = (relative: string) => path.resolve(process.cwd(), 'public', relative);

/** mfapi dates are `DD-MM-YYYY`, newest first, and NAVs are strings. */
const toPoints = (data: Array<{ date: string; nav: string }>): NavPoint[] => {
  const byDate = new Map<string, number>();
  for (const { date, nav } of data) {
    const [day, month, year] = date.split('-');
    const value = Number(nav);
    if (year && Number.isFinite(value) && value > 0) byDate.set(`${year}-${month}-${day}`, value);
  }
  return [...byDate].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, nav]) => ({ date, nav }));
};

const fetchHistory = async (schemeCode: number): Promise<NavPoint[]> => {
  const cacheFile = path.join(CACHE_DIR, `${schemeCode}.json`);
  const cached = await fs.stat(cacheFile).catch(() => null);
  if (cached && Date.now() - cached.mtimeMs < CACHE_MAX_AGE_MS) {
    return JSON.parse(await fs.readFile(cacheFile, 'utf8')) as NavPoint[];
  }

  let response = await fetch(`${MFAPI}/${schemeCode}`);
  for (const wait of RETRY_WAITS_MS) {
    if (response.status !== 429 && response.status < 500) break;
    const retryAfter = Number(response.headers.get('retry-after'));
    await delay(retryAfter > 0 ? Math.min(retryAfter, 120) * 1000 : wait);
    response = await fetch(`${MFAPI}/${schemeCode}`);
  }
  if (!response.ok) throw new Error(`mfapi answered ${response.status} for ${schemeCode}`);
  const payload = (await response.json()) as { data?: Array<{ date: string; nav: string }> };

  const points = toPoints(payload.data ?? []);
  await fs.writeFile(cacheFile, JSON.stringify(points));
  await delay(PAUSE_MS);
  return points;
};

/** Histories for many schemes, a few at a time. A failed scheme is just absent. */
const fetchHistories = async (schemeCodes: number[]): Promise<Map<number, NavPoint[]>> => {
  const histories = new Map<number, NavPoint[]>();
  const queue = [...schemeCodes];
  let failed = 0;

  const worker = async () => {
    for (let code = queue.shift(); code != null; code = queue.shift()) {
      try {
        histories.set(code, cleanNavSeries(await fetchHistory(code)));
      } catch (error) {
        failed++;
        if (failed <= 5) console.warn(`⚠️ ${error instanceof Error ? error.message : error}`);
      }
      const done = histories.size + failed;
      if (done % 250 === 0) console.log(`   ${done}/${schemeCodes.length}`);
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));

  if (failed > 0) console.warn(`⚠️ ${failed} of ${schemeCodes.length} histories failed`);
  return histories;
};

interface ClosedScheme {
  schemeCode: number;
  name: string;
  amc: string;
  category: string;
}

/** Open-ended direct-growth plans that have stopped publishing a NAV. */
const fetchClosedSchemes = async (): Promise<ClosedScheme[]> => {
  const response = await fetch(SCHEME_SNAPSHOT);
  if (!response.ok) throw new Error(`Scheme snapshot answered ${response.status}`);

  const [header, ...rows] = parseCsv(await response.text(), ',').rows;
  const column = (name: string): number => {
    const index = header.indexOf(name);
    if (index === -1) throw new Error(`Scheme snapshot is missing "${name}"`);
    return index;
  };
  const code = column('scheme_code');
  const name = column('scheme_name');
  const amc = column('amc');
  const type = column('scheme_type');
  const category = column('category');
  const plan = column('scheme_plan');
  const option = column('scheme_option');
  const active = column('is_active');

  return rows
    .filter(
      (row) =>
        row[active] === 'false' &&
        row[plan] === 'Direct' &&
        row[option] === 'Growth' &&
        row[type].startsWith('Open'),
    )
    .map((row) => ({
      schemeCode: Number(row[code]),
      name: row[name],
      amc: row[amc],
      category: row[category],
    }))
    .filter((scheme) => Number.isInteger(scheme.schemeCode));
};

const readJson = async (file: string): Promise<unknown> => JSON.parse(await fs.readFile(file, 'utf8'));

const main = async () => {
  const limitFlag = process.argv.indexOf('--limit');
  const limit = limitFlag === -1 ? null : Number(process.argv[limitFlag + 1]);

  const dataset = await readJson(publicFile(DATASET_PATH));
  if (!isFundDataset(dataset)) throw new Error(`${DATASET_PATH} is not a fund dataset`);
  const schemeCodes = dataset.funds.map((fund) => fund.schemeCode).slice(0, limit ?? undefined);

  const amfi = (await readJson(publicFile(AMFI_PATH)).catch(() => null)) as AmfiDataset | null;
  if (!amfi) console.warn(`⚠️ No ${AMFI_PATH}; run \`pnpm sync:amfi\` first for benchmark capture.`);
  const proxyOf = (code: number) => amfi?.funds[String(code)]?.proxyCode;

  // A closed plan is only a survivorship casualty if it is not in the universe.
  const universe = new Set(schemeCodes);
  const closed = limit
    ? []
    : (await fetchClosedSchemes()).filter((scheme) => !universe.has(scheme.schemeCode));

  const wanted = new Set([
    ...schemeCodes,
    ...schemeCodes.map(proxyOf).filter((code): code is number => code != null),
    ...closed.map((scheme) => scheme.schemeCode),
  ]);

  await fs.mkdir(CACHE_DIR, { recursive: true });
  console.log(`📥 Fetching NAV history for ${wanted.size} schemes (${closed.length} closed)…`);
  const histories = await fetchHistories([...wanted]);

  const monthlyByCode = new Map<number, Map<number, number>>();
  const monthly = (code: number): Map<number, number> | undefined => {
    const points = histories.get(code);
    if (!points) return undefined;
    if (!monthlyByCode.has(code)) monthlyByCode.set(code, monthlyReturns(points));
    return monthlyByCode.get(code);
  };

  const funds: Record<string, NavMetrics> = {};
  let withCapture = 0;
  for (const code of schemeCodes) {
    const metrics = computeNavMetrics(histories.get(code) ?? []);
    if (!metrics) continue;

    const proxy = proxyOf(code);
    const benchmark = proxy == null ? undefined : monthly(proxy);
    const capture = benchmark && captureRatios(monthly(code)!, benchmark);
    if (capture) {
      metrics.capture = capture;
      withCapture++;
    }
    funds[String(code)] = metrics;
  }

  const closedFunds: ClosedFund[] = [];
  for (const scheme of closed) {
    const metrics = computeNavMetrics(histories.get(scheme.schemeCode) ?? []);
    if (metrics) closedFunds.push({ ...scheme, metrics });
  }

  const count = Object.keys(funds).length;
  const withRolling3y = Object.values(funds).filter((metrics) => metrics.rolling.y3).length;
  console.log(
    `📊 ${count}/${schemeCodes.length} funds with metrics; ${withRolling3y} with 3Y rolling returns; ` +
      `${withCapture} with benchmark capture; ${closedFunds.length} closed plans`,
  );

  if (limit) {
    console.log('Sample run, nothing written. First fund:');
    console.log(JSON.stringify(Object.entries(funds)[0], null, 2));
    return;
  }
  if (count < schemeCodes.length * MIN_COVERAGE) {
    throw new Error('Too few funds have NAV history; not writing.');
  }

  const generatedAt = new Date().toISOString();
  const metricsDataset: NavMetricsDataset = { generatedAt, count, funds };
  const closedDataset: ClosedFundsDataset = { generatedAt, count: closedFunds.length, funds: closedFunds };

  for (const [relative, payload] of [
    [NAV_METRICS_PATH, metricsDataset],
    [CLOSED_FUNDS_PATH, closedDataset],
  ] as const) {
    await fs.writeFile(publicFile(relative), JSON.stringify(payload));
    const { size } = await fs.stat(publicFile(relative));
    console.log(`✅ Wrote ${relative}: ${payload.count} entries, ${(size / 1024 / 1024).toFixed(2)} MB`);
  }
};

main().catch((error) => {
  console.error('❌ NAV sync failed:', error);
  process.exit(1);
});
