import { describe, expect, it } from 'vitest';
import {
  baselineProblems,
  countDropProblem,
  datasetStats,
  floorProblems,
  type DatasetStats,
} from '@/services/datasetGuards';

/** The committed dataset this was written against. */
const HEALTHY: DatasetStats = { funds: 1553, oneYearCoverage: 90.8, holdingsCoverage: 99 };

describe('datasetStats', () => {
  it('reports count and coverage as percentages', () => {
    const funds = [
      { returns: { oneYear: 12.5 } },
      { returns: { oneYear: 0 } },
      { returns: { oneYear: null } },
      { returns: {} },
    ];

    expect(datasetStats(funds, 3)).toEqual({
      funds: 4,
      oneYearCoverage: 50,
      holdingsCoverage: 75,
    });
  });

  it('does not divide by zero on an empty dataset', () => {
    expect(datasetStats([], 0)).toEqual({ funds: 0, oneYearCoverage: 0, holdingsCoverage: 0 });
  });
});

describe('countDropProblem', () => {
  it('accepts growth and small losses', () => {
    expect(countDropProblem(1553, 1600)).toBeNull();
    expect(countDropProblem(1553, 1500)).toBeNull();
    expect(countDropProblem(1000, 900)).toBeNull(); // exactly 10% is still allowed
  });

  it('flags a drop beyond the limit', () => {
    expect(countDropProblem(1553, 99)).toMatch(/1553 to 99/);
    expect(countDropProblem(1000, 899)).not.toBeNull();
  });

  it('honours a custom limit', () => {
    expect(countDropProblem(1000, 600, 0.5)).toBeNull();
    expect(countDropProblem(1000, 1, 1)).toBeNull(); // 1 disables the check
  });
});

describe('floorProblems', () => {
  it('passes the healthy dataset', () => {
    expect(floorProblems(HEALTHY)).toEqual([]);
  });

  it('fails a sample run written over the published file', () => {
    // The bug this guards: a 99-fund file is non-empty, parseable and recent.
    const problems = floorProblems({ ...HEALTHY, funds: 99 });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/Only 99 funds/);
  });

  it('fails when most funds have lost their returns', () => {
    expect(floorProblems({ ...HEALTHY, oneYearCoverage: 40 })[0]).toMatch(/1Y return/);
  });

  it('honours a custom minimum', () => {
    expect(floorProblems({ ...HEALTHY, funds: 99 }, 50)).toEqual([]);
  });
});

describe('baselineProblems', () => {
  it('passes an unchanged or slightly shifted dataset', () => {
    expect(baselineProblems(HEALTHY, HEALTHY)).toEqual([]);
    expect(
      baselineProblems(HEALTHY, { funds: 1520, oneYearCoverage: 85, holdingsCoverage: 95 }),
    ).toEqual([]);
  });

  it('flags a sharp fund-count drop', () => {
    expect(baselineProblems(HEALTHY, { ...HEALTHY, funds: 1200 })).toHaveLength(1);
  });

  it('flags each coverage figure that fell by more than ten points', () => {
    const problems = baselineProblems(HEALTHY, {
      funds: 1553,
      oneYearCoverage: 70,
      holdingsCoverage: 60,
    });
    expect(problems).toHaveLength(2);
    expect(problems[0]).toMatch(/1Y return coverage fell from 90.8% to 70.0%/);
    expect(problems[1]).toMatch(/Holdings coverage/);
  });
});
