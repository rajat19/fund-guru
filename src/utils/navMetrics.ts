/**
 * Metrics computed from a fund's own NAV history.
 *
 * Everything else in the dataset is a snapshot someone else calculated. These
 * are derived here from daily NAVs, so each number can be traced to two dates
 * and two prices — and they cover what a snapshot cannot: how returns were
 * distributed over time (rolling), how bad the worst stretch was (drawdown), and
 * how the fund behaved when its benchmark fell (capture).
 *
 * Only the derived numbers are published. Daily NAV for the universe is ~40 MB
 * of JSON; these are ~0.5 KB per fund.
 */

import type { HorizonReturns, NavMetrics, RollingStats } from '@/types/enrichment';

/** One NAV observation. Series are ISO-dated, ascending, one point per date. */
export interface NavPoint {
  date: string;
  nav: number;
}

const MS_PER_DAY = 86_400_000;
const dayNumber = (iso: string): number => Date.parse(iso) / MS_PER_DAY;
const round2 = (value: number): number => Math.round(value * 100) / 100;

/**
 * A window's start NAV may be this many days stale: long enough to span a
 * holiday week, short enough that a real hole in the history yields no return
 * instead of a wrong one.
 */
const MAX_GAP_DAYS = 7;
/** Fewer windows than this is an anecdote, not a distribution. */
const MIN_WINDOWS = 20;

/** A one-step move this large that reverses on the next NAV is a typo, not a market. */
const SPIKE_MOVE = 0.25;
const SPIKE_REVERT = 0.1;
/** How close a one-step ratio must be to 10, 100, 0.1… to be a change of units. */
const RESCALE_TOLERANCE = 0.1;

/**
 * Repair the two defects AMFI's NAV history actually contains.
 *
 * Measured on the 1,553-fund universe, 34 funds have a one-step move above 25%
 * that no market produced:
 *
 * - **Face-value changes.** Liquid and money-market funds were re-based from
 *   ₹10 to ₹1,000 units (and a few back), so the NAV jumps 100× overnight —
 *   Navi Liquid goes 2411.58 → 24.12. Earlier points are rescaled into today's
 *   units; without that a liquid fund shows a 99% drawdown.
 * - **Single-day typos.** Invesco Gold FoF reads 11.86, 0.19, 12.00 on
 *   consecutive days. A point that leaps and is undone by the next is dropped.
 *
 * A genuine collapse (a credit-risk fund writing down a bond) is neither a
 * power of ten nor reversed the next day, so it passes through untouched.
 */
export const cleanNavSeries = (points: NavPoint[]): NavPoint[] => {
  const kept: NavPoint[] = [];
  for (let index = 0; index < points.length; index++) {
    const previous = kept[kept.length - 1];
    const next = points[index + 1];
    const isSpike =
      previous != null &&
      next != null &&
      Math.abs(points[index].nav / previous.nav - 1) > SPIKE_MOVE &&
      Math.abs(next.nav / previous.nav - 1) < SPIKE_REVERT;
    if (!isSpike) kept.push(points[index]);
  }

  // Walk backwards so every point ends up in the units of the latest NAV.
  const cleaned: NavPoint[] = new Array(kept.length);
  let scale = 1;
  for (let index = kept.length - 1; index >= 0; index--) {
    cleaned[index] = scale === 1 ? kept[index] : { date: kept[index].date, nav: kept[index].nav * scale };
    if (index === 0) break;

    const ratio = kept[index].nav / kept[index - 1].nav;
    const power = Math.round(Math.log10(ratio));
    if (power !== 0 && Math.abs(ratio / 10 ** power - 1) < RESCALE_TOLERANCE) scale *= 10 ** power;
  }
  return cleaned;
};

/** Day number `years` before `iso`, clamping 29 Feb to 28 Feb. */
const yearsBefore = (iso: string, years: number): number => {
  const date = new Date(iso);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCFullYear(date.getUTCFullYear() - years);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.getTime() / MS_PER_DAY;
};

/** Index of the last element `<= target` in an ascending array, or -1. */
const indexOnOrBefore = (sorted: number[], target: number): number => {
  let low = 0;
  let high = sorted.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (sorted[mid] <= target) {
      found = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found;
};

/**
 * Return over the `years` ending at point `index`, percent: absolute for one
 * year, annualised beyond. Null when the history does not reach back that far.
 */
const windowReturn = (points: NavPoint[], days: number[], index: number, years: number): number | null => {
  const target = yearsBefore(points[index].date, years);
  const start = indexOnOrBefore(days, target);
  if (start < 0 || target - days[start] > MAX_GAP_DAYS) return null;
  return (Math.pow(points[index].nav / points[start].nav, 1 / years) - 1) * 100;
};

/** Linear-interpolated quantile of an ascending array. */
const quantile = (sorted: number[], q: number): number => {
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
};

const rollingStats = (points: NavPoint[], days: number[], years: number): RollingStats | undefined => {
  const returns: number[] = [];
  for (let index = 0; index < points.length; index++) {
    const value = windowReturn(points, days, index, years);
    if (value != null) returns.push(value);
  }
  if (returns.length < MIN_WINDOWS) return undefined;

  returns.sort((a, b) => a - b);
  return {
    count: returns.length,
    min: round2(returns[0]),
    p25: round2(quantile(returns, 0.25)),
    median: round2(quantile(returns, 0.5)),
    p75: round2(quantile(returns, 0.75)),
    max: round2(returns[returns.length - 1]),
    negativePct: round2((100 * returns.filter((value) => value < 0).length) / returns.length),
  };
};

const maxDrawdown = (points: NavPoint[]): NavMetrics['maxDrawdown'] => {
  let peak = 0;
  let worst = 0;
  let worstPeak = 0;
  let trough = 0;

  for (let index = 1; index < points.length; index++) {
    if (points[index].nav > points[peak].nav) peak = index;
    const drawdown = points[index].nav / points[peak].nav - 1;
    if (drawdown < worst) {
      worst = drawdown;
      worstPeak = peak;
      trough = index;
    }
  }

  const recovered = points.slice(trough + 1).find((point) => point.nav >= points[worstPeak].nav);
  return {
    pct: round2(worst * 100),
    peak: points[worstPeak].date,
    trough: points[trough].date,
    recovered: worst < 0 ? recovered?.date ?? null : null,
  };
};

/**
 * Period returns from the last NAV of each bucket, for consecutive buckets only.
 *
 * Bucketing is what makes volatility comparable across fund types: liquid funds
 * publish a NAV every calendar day and equity funds only on trading days, so
 * daily returns scaled by one constant would be wrong for one of them.
 */
const bucketReturns = (points: NavPoint[], bucketOf: (point: NavPoint) => number): Map<number, number> => {
  const closes = new Map<number, number>();
  for (const point of points) closes.set(bucketOf(point), point.nav);

  const returns = new Map<number, number>();
  for (const [bucket, nav] of closes) {
    const previous = closes.get(bucket - 1);
    if (previous != null) returns.set(bucket, nav / previous - 1);
  }
  return returns;
};

/** Weeks start on Monday: day 0 (1970-01-01) was a Thursday. */
const weekOf = (point: NavPoint): number => Math.floor((dayNumber(point.date) + 3) / 7);
const monthOf = (point: NavPoint): number =>
  Number(point.date.slice(0, 4)) * 12 + Number(point.date.slice(5, 7)) - 1;

const WEEKS_PER_YEAR = 52;
const VOLATILITY_WEEKS = 3 * WEEKS_PER_YEAR;

const weeklyRisk = (points: NavPoint[]): Pick<NavMetrics, 'volatility' | 'downsideDeviation'> => {
  const returns = [...bucketReturns(points, weekOf).values()].slice(-VOLATILITY_WEEKS);
  if (returns.length < WEEKS_PER_YEAR) return { volatility: null, downsideDeviation: null };

  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1);
  const downside = returns.reduce((sum, value) => sum + Math.min(value, 0) ** 2, 0) / returns.length;
  const annualise = Math.sqrt(WEEKS_PER_YEAR) * 100;

  return {
    volatility: round2(Math.sqrt(variance) * annualise),
    downsideDeviation: round2(Math.sqrt(downside) * annualise),
  };
};

/** Calendar-month returns keyed by month number, for `captureRatios`. */
export const monthlyReturns = (points: NavPoint[]): Map<number, number> => bucketReturns(points, monthOf);

const CAPTURE_MONTHS = 36;
const MIN_CAPTURE_MONTHS = 24;
const MIN_MONTHS_PER_SIDE = 6;

const geometricMean = (returns: number[]): number =>
  Math.pow(returns.reduce((product, value) => product * (1 + value), 1), 1 / returns.length) - 1;

/**
 * Up and down capture over the last 36 months both series cover.
 *
 * Up capture is the fund's compounded return in the months the benchmark rose,
 * as a percentage of the benchmark's; down capture the same for months it fell.
 * Below 100 on the downside is the property worth paying an active fee for.
 */
export const captureRatios = (
  fund: Map<number, number>,
  benchmark: Map<number, number>,
): NavMetrics['capture'] => {
  const months = [...fund.keys()]
    .filter((month) => benchmark.has(month))
    .sort((a, b) => a - b)
    .slice(-CAPTURE_MONTHS);
  if (months.length < MIN_CAPTURE_MONTHS) return undefined;

  const side = (keep: (benchmarkReturn: number) => boolean): number | null => {
    const kept = months.filter((month) => keep(benchmark.get(month)!));
    if (kept.length < MIN_MONTHS_PER_SIDE) return null;
    const benchmarkMean = geometricMean(kept.map((month) => benchmark.get(month)!));
    if (benchmarkMean === 0) return null;
    return round2((100 * geometricMean(kept.map((month) => fund.get(month)!))) / benchmarkMean);
  };

  const up = side((value) => value > 0);
  const down = side((value) => value < 0);
  return up == null || down == null ? undefined : { up, down, months: months.length };
};

/** Null when there is not enough history to say anything. */
export const computeNavMetrics = (points: NavPoint[]): NavMetrics | null => {
  if (points.length < 2) return null;

  const days = points.map((point) => dayNumber(point.date));
  const last = points.length - 1;
  const trailing = (years: number): number | null => {
    const value = windowReturn(points, days, last, years);
    return value == null ? null : round2(value);
  };
  const horizons: HorizonReturns = { y1: trailing(1), y3: trailing(3), y5: trailing(5), y10: trailing(10) };

  const rolling: NavMetrics['rolling'] = {};
  for (const [key, years] of [['y1', 1], ['y3', 3], ['y5', 5]] as const) {
    const stats = rollingStats(points, days, years);
    if (stats) rolling[key] = stats;
  }

  return {
    from: points[0].date,
    to: points[last].date,
    points: points.length,
    trailing: horizons,
    rolling,
    maxDrawdown: maxDrawdown(points),
    ...weeklyRisk(points),
  };
};
