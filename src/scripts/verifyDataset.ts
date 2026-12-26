/**
 * CI guard for the published dataset.
 *
 * The app's primary data source is a committed JSON file. If a sync half-writes
 * it, or someone commits an old-schema version, the app silently falls back to
 * Firestore and starts burning read quota. This makes that a build failure
 * instead of a surprise on the billing page.
 *
 * It also refuses a dataset that is implausibly small (a sample run written over
 * the real file) or that has lost funds or field coverage against a baseline.
 *
 * Usage: pnpm verify:dataset [--max-age-days 45] [--age-warn-only] [--min-funds 1000] [--baseline <dir>]
 *
 * --age-warn-only reports a stale dataset as a warning instead of failing. The
 * deploy passes it so old data cannot block a code-only fix; the scheduled
 * staleness check does not, so the age limit is still enforced somewhere.
 *
 * --baseline points at a directory holding a previous `data/funds.json` (and
 * `data/holdings.json`); the refresh workflow passes a copy of the committed files.
 */

import fs from 'fs/promises';
import path from 'path';
import { DATASET_PATH, isFundDataset } from '@/types/dataset';
import { HOLDINGS_PATH, isHoldingsDataset } from '@/types/holdings';
import {
  baselineProblems,
  datasetStats,
  DEFAULT_MIN_FUNDS,
  floorProblems,
  type DatasetStats,
} from '@/services/datasetGuards';

const DEFAULT_MAX_AGE_DAYS = 45;

const fail = (message: string): never => {
  console.error(`❌ ${message}`);
  process.exit(1);
};

const flagValue = (args: string[], name: string): string | undefined => {
  const index = args.indexOf(name);
  return index !== -1 ? args[index + 1] : undefined;
};

/** Stats of a previous dataset to compare against. An unreadable baseline is an error, not a skip. */
async function readBaselineStats(root: string): Promise<DatasetStats> {
  const funds: unknown = JSON.parse(await fs.readFile(path.join(root, DATASET_PATH), 'utf-8'));
  if (!isFundDataset(funds)) {
    throw new Error(`${path.join(root, DATASET_PATH)} is not a dataset envelope.`);
  }

  // The baseline may predate holdings.json; that just means nothing to drop from.
  let holdingsCount = 0;
  try {
    const holdings: unknown = JSON.parse(
      await fs.readFile(path.join(root, HOLDINGS_PATH), 'utf-8'),
    );
    if (isHoldingsDataset(holdings)) holdingsCount = Object.keys(holdings.funds).length;
  } catch {
    // no baseline holdings
  }

  return datasetStats(funds.funds, holdingsCount);
}

/**
 * Holdings power overlap analysis in the builder. Their absence is a warning, not
 * a failure: the builder still works, it just cannot tell whether two funds hold
 * the same things.
 *
 * Returns how many funds have holdings, so the caller can compare coverage
 * against a baseline.
 */
async function verifyHoldings(fundCount: number): Promise<number> {
  const target = path.resolve(process.cwd(), 'public', HOLDINGS_PATH);

  let raw: string;
  try {
    raw = await fs.readFile(target, 'utf-8');
  } catch {
    console.warn(
      `⚠️ ${HOLDINGS_PATH} is missing — overlap analysis will be unavailable. Re-run \`pnpm sync:data\`.`,
    );
    return 0;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fail(`${target} is not valid JSON.`);
  }

  if (!isHoldingsDataset(parsed)) {
    return fail(`${target} is not a recognised holdings dataset.`);
  }

  const entries = Object.values(parsed.funds);
  const empty = entries.filter((e) => !e.holdings || e.holdings.length === 0).length;
  if (empty > 0) return fail(`${empty} holdings entries have no holdings.`);

  const covered = (entries.length / Math.max(1, fundCount)) * 100;
  const sizeMb = Buffer.byteLength(raw) / 1024 / 1024;
  console.log(
    `✅ ${HOLDINGS_PATH}: ${entries.length} funds (${covered.toFixed(0)}% of the universe), ${sizeMb.toFixed(2)} MB`,
  );

  if (covered < 50) {
    console.warn(`⚠️ Only ${covered.toFixed(0)}% of funds have holdings — overlap checks will be partial.`);
  }

  return entries.length;
}

async function main() {
  const args = process.argv.slice(2);
  const maxAgeIndex = args.indexOf('--max-age-days');
  const maxAgeDays =
    maxAgeIndex !== -1 && args[maxAgeIndex + 1]
      ? Number(args[maxAgeIndex + 1])
      : DEFAULT_MAX_AGE_DAYS;
  const ageWarnOnly = args.includes('--age-warn-only');
  const minFunds = Number(flagValue(args, '--min-funds') ?? DEFAULT_MIN_FUNDS);
  const baselineDir = flagValue(args, '--baseline');

  const target = path.resolve(process.cwd(), 'public', DATASET_PATH);

  let raw: string;
  try {
    raw = await fs.readFile(target, 'utf-8');
  } catch {
    return fail(
      `${target} is missing. Run \`pnpm sync:data\` locally and commit the result.`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    return fail(`${target} is not valid JSON: ${error}`);
  }

  if (!isFundDataset(parsed)) {
    return fail(
      `${target} is not a dataset envelope. Expected { generatedAt, count, funds }.`,
    );
  }

  if (parsed.funds.length === 0) {
    return fail(`${target} contains no funds.`);
  }

  if (parsed.count !== parsed.funds.length) {
    return fail(
      `${target} count field says ${parsed.count} but contains ${parsed.funds.length} funds.`,
    );
  }

  const generatedAt = new Date(parsed.generatedAt);
  if (Number.isNaN(generatedAt.getTime())) {
    return fail(`${target} has an unparseable generatedAt: ${parsed.generatedAt}`);
  }

  const ageDays = (Date.now() - generatedAt.getTime()) / 86_400_000;
  if (ageDays > maxAgeDays) {
    const stale = `${DATASET_PATH} was generated ${ageDays.toFixed(0)} days ago (limit ${maxAgeDays}). Re-run \`pnpm sync:data\`.`;
    if (!ageWarnOnly) return fail(stale);
    // `::warning` is a GitHub Actions annotation; anywhere else it is just a prefixed line.
    console.log(`::warning title=Stale dataset::${stale}`);
  }

  // A fund with no scheme name or id is unusable downstream, and indicates the
  // Groww response shape shifted under us.
  const malformed = parsed.funds.filter((fund) => !fund?.id || !fund?.schemeName);
  if (malformed.length > 0) {
    return fail(`${malformed.length} funds are missing an id or schemeName.`);
  }

  // Fields the investment builder depends on. Absent means the file predates
  // them and needs a re-sync — a warning rather than a failure, since the
  // builder degrades to sub-category diversification without them.
  const withMinimum = parsed.funds.filter((fund) => fund.minInvestment != null).length;
  if (withMinimum === 0) {
    console.warn(
      '⚠️ No fund reports a minimum investment. Re-run `pnpm sync:data` so the builder can respect scheme minimums.',
    );
  }

  // SIP mode binds on the SIP minimum, which is roughly 5x lower than the
  // lumpsum one, and on sip_allowed to skip the ~27 lumpsum-only schemes.
  const withSipMinimum = parsed.funds.filter((fund) => fund.minSipInvestment != null).length;
  if (withSipMinimum === 0) {
    console.warn(
      '⚠️ No fund reports a SIP minimum. The SIP builder will fall back to lumpsum minimums, which are far higher — re-run `pnpm sync:data`.',
    );
  }

  const withSipAllowed = parsed.funds.filter((fund) => fund.sipAllowed != null).length;
  if (withSipAllowed === 0) {
    console.warn(
      '⚠️ No fund reports whether it accepts a SIP. Lumpsum-only schemes will not be filtered out of SIP plans — re-run `pnpm sync:data`.',
    );
  }

  const holdingsCount = await verifyHoldings(parsed.funds.length);
  const stats = datasetStats(parsed.funds, holdingsCount);

  // Plausibility. The checks above pass on a 99-fund sample written over the real
  // file — it is non-empty, parseable and recent — so size and coverage are
  // checked on their own, and against the previous dataset when one is given.
  const problems = floorProblems(stats, minFunds);

  if (baselineDir) {
    const baseline = await readBaselineStats(baselineDir);
    console.log(
      `📊 Against baseline: funds ${baseline.funds} → ${stats.funds}, ` +
        `1Y return coverage ${baseline.oneYearCoverage.toFixed(1)}% → ${stats.oneYearCoverage.toFixed(1)}%, ` +
        `holdings coverage ${baseline.holdingsCoverage.toFixed(1)}% → ${stats.holdingsCoverage.toFixed(1)}%`,
    );
    problems.push(...baselineProblems(baseline, stats));
  }

  if (problems.length > 0) {
    return fail(`${target} failed plausibility checks:\n   - ${problems.join('\n   - ')}`);
  }

  const sizeMb = Buffer.byteLength(raw) / 1024 / 1024;
  console.log(
    `✅ ${DATASET_PATH}: ${parsed.funds.length} funds, ${sizeMb.toFixed(2)} MB, ` +
      `generated ${ageDays.toFixed(1)} days ago, 1Y return coverage ${stats.oneYearCoverage.toFixed(1)}%`,
  );
}

main().catch((error) => {
  console.error('verify:dataset failed:', error);
  process.exit(1);
});
