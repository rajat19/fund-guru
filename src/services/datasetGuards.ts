/**
 * Plausibility checks on a fund dataset, shared by the sync (before it writes)
 * and `pnpm verify:dataset` (before CI ships or a refresh PR is opened).
 *
 * Pure on purpose: every function returns the problems it found, or none, and
 * the caller decides how to fail.
 *
 * The defaults are set against the committed dataset — 1,553 funds, 90.8% with a
 * 1Y return, 99% with holdings — with enough room that ordinary churn passes.
 */

import type { MutualFund } from '@/types/mutualFund';

/** Largest share of the fund universe a refresh may lose against the previous file. */
export const DEFAULT_MAX_COUNT_DROP = 0.1;
/** India has ~1,500 direct-plan schemes; far fewer is a partial scrape, not a universe. */
export const DEFAULT_MIN_FUNDS = 1000;
/** Percent of funds that must carry a 1Y return. */
export const MIN_ONE_YEAR_COVERAGE = 75;
/** Largest fall in a coverage figure against the previous file, in percentage points. */
export const MAX_COVERAGE_DROP_POINTS = 10;

export interface DatasetStats {
  funds: number;
  /** Percent of funds with a 1Y return. */
  oneYearCoverage: number;
  /** Percent of funds with a holdings entry. */
  holdingsCoverage: number;
}

export const datasetStats = (
  funds: Pick<MutualFund, 'returns'>[],
  holdingsCount: number,
): DatasetStats => {
  const percent = (n: number) => (funds.length > 0 ? (100 * n) / funds.length : 0);
  return {
    funds: funds.length,
    oneYearCoverage: percent(funds.filter((fund) => fund.returns?.oneYear != null).length),
    holdingsCoverage: percent(holdingsCount),
  };
};

/** A problem if `next` is more than `maxDrop` (a 0-1 share) smaller than `previous`. */
export const countDropProblem = (
  previous: number,
  next: number,
  maxDrop: number = DEFAULT_MAX_COUNT_DROP,
): string | null =>
  next < previous * (1 - maxDrop)
    ? `Fund count fell from ${previous} to ${next}, more than the ${(maxDrop * 100).toFixed(0)}% allowed.`
    : null;

/** Checks that need no history: is this a plausible universe at all? */
export const floorProblems = (
  stats: DatasetStats,
  minFunds: number = DEFAULT_MIN_FUNDS,
): string[] => {
  const problems: string[] = [];
  if (stats.funds < minFunds) {
    problems.push(
      `Only ${stats.funds} funds; a full universe has at least ${minFunds}. ` +
        'This looks like a partial run (--limit / --max-schemes) written over the published file.',
    );
  }
  if (stats.oneYearCoverage < MIN_ONE_YEAR_COVERAGE) {
    problems.push(
      `Only ${stats.oneYearCoverage.toFixed(1)}% of funds have a 1Y return (minimum ${MIN_ONE_YEAR_COVERAGE}%).`,
    );
  }
  return problems;
};

/** Checks against the previous dataset: did this refresh lose funds or fields? */
export const baselineProblems = (
  baseline: DatasetStats,
  next: DatasetStats,
  maxCountDrop: number = DEFAULT_MAX_COUNT_DROP,
): string[] => {
  const problems: string[] = [];

  const countDrop = countDropProblem(baseline.funds, next.funds, maxCountDrop);
  if (countDrop) problems.push(countDrop);

  const coverage: Array<[string, keyof DatasetStats]> = [
    ['1Y return', 'oneYearCoverage'],
    ['Holdings', 'holdingsCoverage'],
  ];
  for (const [label, key] of coverage) {
    if (baseline[key] - next[key] > MAX_COVERAGE_DROP_POINTS) {
      problems.push(
        `${label} coverage fell from ${baseline[key].toFixed(1)}% to ${next[key].toFixed(1)}%, ` +
          `more than the ${MAX_COVERAGE_DROP_POINTS} points allowed.`,
      );
    }
  }

  return problems;
};
