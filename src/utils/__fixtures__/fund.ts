import { MutualFund } from '@/types/mutualFund';

/**
 * Partial one level deep for the nested metric groups, but leaving leaf values
 * (including Date) alone — `Partial<Date>` is not a Date.
 */
type DeepPartial<T> = {
  [K in keyof T]?: NonNullable<T[K]> extends Date
    ? T[K]
    : NonNullable<T[K]> extends object
      ? Partial<NonNullable<T[K]>>
      : T[K];
};

/** The nested metric groups, which merge rather than replace wholesale. */
const GROUPS = [
  'returns',
  'ratios',
  'portfolioMetrics',
  'rankings',
  'categoryReturns',
  'indexReturns',
  'riskMetrics',
  'ratings',
  'sectors',
] as const;

/**
 * Builds a MutualFund with every optional field absent by default, so a test
 * only states the fields it actually cares about. This matters here: most of
 * the interesting behaviour in the scoring and tax code is about how missing
 * data is handled, and a fixture that quietly filled everything in would hide
 * exactly the bugs worth catching.
 *
 * Scalar overrides are applied by spreading rather than by enumerating each
 * field. An earlier version listed them one by one, which meant every new field
 * on MutualFund was silently dropped by the fixture until someone noticed a test
 * failing for the wrong reason — that happened three times (exitLoad,
 * inceptionDate, minInvestment). Spreading makes new fields work automatically.
 */
export const makeFund = (overrides: DeepPartial<MutualFund> = {}): MutualFund => {
  const base: MutualFund = {
    id: 'fund-1',
    schemeName: 'Test Scheme Direct Growth',
    fundName: 'Test Scheme',
    fundHouse: 'Test AMC',
    category: 'Equity',
    subCategory: 'Large Cap Fund',
    schemeCode: 1,
    expenseRatio: null,
    logoUrl: null,
    planType: 'Direct',
    schemeType: 'Growth',
    // Explicitly null rather than undefined so a test that cares must opt in.
    exitLoad: null,
    inceptionDate: null,
    returns: {},
    ratios: {},
    portfolioMetrics: {},
    rankings: {},
    categoryReturns: {},
    indexReturns: {},
    riskMetrics: {},
    ratings: {},
    sectors: {},
  };

  const merged = { ...base, ...(overrides as Partial<MutualFund>) } as MutualFund;

  // Nested groups merge onto the empty defaults instead of being replaced, so a
  // test can set one return without wiping the others.
  for (const group of GROUPS) {
    merged[group] = {
      ...(base[group] as object),
      ...((overrides[group] ?? {}) as object),
    } as never;
  }

  return merged;
};

/**
 * A peer group where a single metric varies linearly, for percentile assertions.
 */
export const makePeerGroup = (
  values: Array<number | null>,
  assign: (fund: MutualFund, value: number | null) => void,
  subCategory = 'Large Cap Fund',
): MutualFund[] =>
  values.map((value, index) => {
    const fund = makeFund({ id: `fund-${index}`, subCategory });
    assign(fund, value);
    return fund;
  });

/**
 * 1Y/3Y/5Y returns that put the given annualised return into each of the three
 * non-overlapping periods the scoring engine reads back out of them: the last
 * year, years 2-3 back, and years 4-5 back.
 *
 * Tests need this because a fund that trails its peers in all three periods is
 * screened out as a persistent laggard. In a small fixture ordered by one
 * number that is the weakest fund every time, so a fixture meant to clear the
 * gates has to be ahead somewhere.
 */
export const returnsFromPeriods = (
  recent: number,
  middle: number,
  early: number,
): { oneYear: number; threeYear: number; fiveYear: number } => {
  const growth = (percent: number, years: number) => (1 + percent / 100) ** years;
  const threeYearGrowth = growth(recent, 1) * growth(middle, 2);
  const fiveYearGrowth = threeYearGrowth * growth(early, 2);
  return {
    oneYear: recent,
    threeYear: (threeYearGrowth ** (1 / 3) - 1) * 100,
    fiveYear: (fiveYearGrowth ** (1 / 5) - 1) * 100,
  };
};
