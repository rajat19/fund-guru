import { describe, expect, it } from 'vitest';
import {
  captureRatios,
  cleanNavSeries,
  computeNavMetrics,
  monthlyReturns,
  type NavPoint,
} from './navMetrics';

const DAY = 86_400_000;

/** One point per calendar day from `start`, NAV given by `navAt(dayIndex)`. */
const series = (start: string, days: number, navAt: (index: number) => number): NavPoint[] =>
  Array.from({ length: days }, (_, index) => ({
    date: new Date(Date.parse(start) + index * DAY).toISOString().slice(0, 10),
    nav: navAt(index),
  }));

/** Grows 10% a year, continuously. */
const steady = (index: number) => 100 * Math.pow(1.1, index / 365.25);

describe('computeNavMetrics', () => {
  it('returns null without a second point', () => {
    expect(computeNavMetrics([{ date: '2024-01-01', nav: 10 }])).toBeNull();
  });

  it('finds the same return in every window of a steadily growing fund', () => {
    const metrics = computeNavMetrics(series('2019-01-01', 365 * 6, steady))!;

    expect(metrics.from).toBe('2019-01-01');
    expect(metrics.trailing.y1).toBeCloseTo(10, 0);
    expect(metrics.trailing.y5).toBeCloseTo(10, 1);
    expect(metrics.trailing.y10).toBeNull();

    expect(metrics.rolling.y3!.min).toBeCloseTo(10, 1);
    expect(metrics.rolling.y3!.max).toBeCloseTo(10, 1);
    expect(metrics.rolling.y3!.negativePct).toBe(0);
    // One window per day once three years have passed.
    expect(metrics.rolling.y3!.count).toBeGreaterThan(365 * 3 - 5);

    expect(metrics.maxDrawdown.pct).toBe(0);
    expect(metrics.volatility).toBeCloseTo(0, 1);
  });

  it('measures the worst peak-to-trough fall and when it was recovered', () => {
    const navs = [100, 120, 90, 80, 110, 125, 124];
    const metrics = computeNavMetrics(series('2024-01-01', navs.length, (index) => navs[index]))!;

    expect(metrics.maxDrawdown).toEqual({
      pct: -33.33,
      peak: '2024-01-02',
      trough: '2024-01-04',
      recovered: '2024-01-06',
    });
    expect(metrics.rolling).toEqual({});
    expect(metrics.volatility).toBeNull();
  });

  it('reports an unrecovered drawdown as such', () => {
    const metrics = computeNavMetrics(series('2024-01-01', 3, (index) => [100, 50, 60][index]))!;
    expect(metrics.maxDrawdown.recovered).toBeNull();
  });

  it('refuses a return across a hole in the history', () => {
    // Ends 2024-01-05; one year earlier falls inside a two-month hole.
    const whole = series('2022-01-01', 735, steady);
    const holed = whole.filter((point) => point.date < '2022-12-01' || point.date > '2023-02-01');

    expect(whole[whole.length - 1].date).toBe('2024-01-05');
    expect(computeNavMetrics(whole)!.trailing.y1).toBeCloseTo(10, 0);
    expect(computeNavMetrics(holed)!.trailing.y1).toBeNull();
  });

  it('annualises weekly volatility', () => {
    // Alternating ±1% weeks: weekly stdev ≈ 1%, annualised ≈ 7.2%.
    const metrics = computeNavMetrics(
      series('2021-01-04', 7 * 120, (index) => 100 * (Math.floor(index / 7) % 2 === 0 ? 1 : 1.01)),
    )!;
    expect(metrics.volatility).toBeGreaterThan(6.5);
    expect(metrics.volatility).toBeLessThan(8);
  });
});

describe('captureRatios', () => {
  // A benchmark that alternates +4% and -3% months, and a fund that moves
  // 1.5× as far in up months and half as far in down months.
  const month = (index: number) => `${2020 + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
  const monthEnds = (returnAt: (index: number) => number): NavPoint[] => {
    let nav = 100;
    return Array.from({ length: 40 }, (_, index) => {
      if (index > 0) nav *= 1 + returnAt(index);
      return { date: `${month(index)}-28`, nav };
    });
  };
  const benchmark = monthEnds((index) => (index % 2 === 0 ? 0.04 : -0.03));
  const fund = monthEnds((index) => (index % 2 === 0 ? 0.06 : -0.015));

  it('is 100/100 against itself', () => {
    const returns = monthlyReturns(benchmark);
    expect(captureRatios(returns, returns)).toEqual({ up: 100, down: 100, months: 36 });
  });

  it('separates behaviour in rising and falling months', () => {
    expect(captureRatios(monthlyReturns(fund), monthlyReturns(benchmark))).toEqual({
      up: 150,
      down: 50,
      months: 36,
    });
  });

  it('declines when the overlap is too short', () => {
    expect(captureRatios(monthlyReturns(fund.slice(0, 12)), monthlyReturns(benchmark))).toBeUndefined();
  });
});

describe('cleanNavSeries', () => {
  const at = (navs: number[]): NavPoint[] => series('2022-11-23', navs.length, (index) => navs[index]);
  const navs = (points: NavPoint[]) => points.map((point) => Number(point.nav.toFixed(4)));

  it('rescales history across a face-value change (Navi Liquid, Nov 2022)', () => {
    const cleaned = cleanNavSeries(at([2411.1586, 2411.5787, 24.1242, 24.1273]));
    expect(navs(cleaned)).toEqual([24.1116, 24.1158, 24.1242, 24.1273]);
    expect(computeNavMetrics(cleaned)!.maxDrawdown.pct).toBe(0);
  });

  it('rescales upward changes too (HDFC Liquid, Aug 2015)', () => {
    expect(navs(cleanNavSeries(at([28.5603, 2857.24, 2857.9])))).toEqual([2856.03, 2857.24, 2857.9]);
  });

  it('drops a one-day typo (Invesco Gold FoF, Oct 2019)', () => {
    expect(navs(cleanNavSeries(at([12.0173, 11.8649, 0.1916, 11.997, 11.9159])))).toEqual([
      12.0173, 11.8649, 11.997, 11.9159,
    ]);
  });

  it('leaves a real write-down alone', () => {
    const crash = [10, 10.01, 5.2, 5.21, 5.19];
    expect(navs(cleanNavSeries(at(crash)))).toEqual(crash);
  });
});
