import { describe, expect, it } from 'vitest';
import {
  buildScoringContext,
  calculateFundScore,
  defaultWeights,
  describeStrengths,
  peerGroupKey,
  percentileRank,
  rankFunds,
  scoreFund,
  shortlistFunds,
} from '@/utils/scoringEngine';
import { MutualFund } from '@/types/mutualFund';
import { makeFund, returnsFromPeriods } from '@/utils/__fixtures__/fund';

type Overrides = Parameters<typeof makeFund>[0];

/**
 * An active equity fund that clears every gate.
 *
 * Funds built from this are ordered by `base` in the two recent periods and in
 * reverse in the earliest one. That keeps the overall order by `base` while
 * making sure no fund trails its peers in all three periods — which would
 * screen it out as a persistent laggard and fail tests for the wrong reason.
 */
const covered = (id: string, base: number, overrides: Overrides = {}): MutualFund =>
  makeFund({
    id,
    schemeName: `${id} Fund`,
    subCategory: 'Flexi Cap',
    aum: 5000,
    expenseRatio: 1,
    returns: returnsFromPeriods(base, base, 30 - base),
    ratios: { standardDeviation: 15 },
    ...overrides,
  });

/** Eight covered funds, so peer-group size never limits confidence. */
const field = (overrides: Overrides = {}): MutualFund[] =>
  [10, 11, 12, 13, 14, 15, 16, 17].map((base) => covered(`field-${base}`, base, overrides));

const scoreIn = (fund: MutualFund, peers: MutualFund[]) =>
  scoreFund(fund, buildScoringContext([fund, ...peers]));

describe('percentileRank', () => {
  it('returns 50 for a degenerate distribution', () => {
    expect(percentileRank([], 5)).toBe(50);
    expect(percentileRank([5], 5)).toBe(50);
  });

  it('places the lowest and highest values at the extremes', () => {
    const sorted = [1, 2, 3, 4];
    expect(percentileRank(sorted, 1)).toBeLessThan(20);
    expect(percentileRank(sorted, 4)).toBeGreaterThan(80);
  });

  it('splits ties so an all-identical distribution lands at 50', () => {
    expect(percentileRank([7, 7, 7, 7], 7)).toBe(50);
  });

  it('is monotonic in the value', () => {
    const sorted = [10, 20, 30, 40, 50];
    const ranks = [5, 15, 25, 35, 45, 55].map((v) => percentileRank(sorted, v));
    for (let i = 1; i < ranks.length; i++) {
      expect(ranks[i]).toBeGreaterThanOrEqual(ranks[i - 1]);
    }
  });
});

describe('peerGroupKey', () => {
  it('prefers sub-category', () => {
    expect(peerGroupKey(makeFund({ subCategory: 'Small Cap Fund', category: 'Equity' }))).toBe(
      'Small Cap Fund',
    );
  });

  it('falls back to category when sub-category is blank', () => {
    expect(peerGroupKey(makeFund({ subCategory: '   ', category: 'Debt' }))).toBe('Debt');
  });
});

describe('default weights', () => {
  it('sum to 1, so a weight of 0.3 means 30% of the score', () => {
    const total = Object.values(defaultWeights).reduce((sum, w) => sum + w, 0);
    expect(total).toBeCloseTo(1, 10);
  });
});

describe('consistency', () => {
  it('reads three non-overlapping periods back out of the 1Y/3Y/5Y returns', () => {
    const fund = covered('target', 0, { returns: returnsFromPeriods(4, 15, 9) });
    const { periods } = scoreIn(fund, field());

    expect(periods.map((p) => p.label)).toEqual(['Last year', 'Years 2-3 back', 'Years 4-5 back']);
    expect(periods[0].annualisedReturn).toBeCloseTo(4, 6);
    expect(periods[1].annualisedReturn).toBeCloseTo(15, 6);
    expect(periods[2].annualisedReturn).toBeCloseTo(9, 6);
  });

  it('uses the periods a younger fund does have, at the weight they have earned', () => {
    const young = covered('young', 0, { returns: { oneYear: 20, threeYear: 20 } });
    const breakdown = scoreIn(young, field());

    expect(breakdown.periods).toHaveLength(2);
    expect(breakdown.percentiles.consistency).toBeGreaterThan(80);
    // Two of three periods back two thirds of the 0.5 consistency weight; cost
    // and volatility are whole. A short history must not look like a full one.
    expect(breakdown.coverage).toBeCloseTo(0.5 * (2 / 3) + 0.5, 6);
    expect(breakdown.score).toBeLessThan(breakdown.measuredScore);
  });

  it('does not treat a single period as consistency', () => {
    // One return is the trailing number the signal exists to avoid leaning on.
    // Judged on it, a fund with one bad year was placed in the bottom 4% of its
    // peers at 80% coverage.
    const oneYearOld = covered('one-year', 0, { returns: { oneYear: 1 } });
    const breakdown = scoreIn(oneYearOld, field());

    expect(breakdown.periods).toHaveLength(1);
    expect(breakdown.percentiles.consistency).toBeUndefined();
    expect(breakdown.hasSufficientData).toBe(false);
    expect(breakdown.score).toBeNull();
    expect(breakdown.exclusions[0]).toMatch(/fewer than two periods/);
  });

  it('does not let one strong year carry a fund', () => {
    // The trailing 5Y number prefers the fund with one huge year. Standing in
    // each period separately prefers the one that was ahead every time.
    const steady = covered('steady', 0, { returns: returnsFromPeriods(12, 12, 12) });
    const oneHit = covered('one-hit', 0, { returns: returnsFromPeriods(80, 2, 2) });
    const others = [8, 9, 10, 11].map((r) =>
      covered(`other-${r}`, 0, { returns: returnsFromPeriods(r, r, r) }),
    );
    const context = buildScoringContext([steady, oneHit, ...others]);

    expect(oneHit.returns.fiveYear).toBeGreaterThan(steady.returns.fiveYear as number);

    const steadyScore = scoreFund(steady, context);
    const oneHitScore = scoreFund(oneHit, context);
    expect(steadyScore.percentiles.consistency).toBeGreaterThan(
      oneHitScore.percentiles.consistency as number,
    );
    expect(steadyScore.score).toBeGreaterThan(oneHitScore.score as number);
  });
});

describe('cost and volatility', () => {
  it('scores the cheaper fund higher', () => {
    const cheap = covered('cheap', 13, { expenseRatio: 0.2 });
    const dear = covered('dear', 13, { expenseRatio: 1.4 });
    const context = buildScoringContext([cheap, dear, ...field()]);

    expect(scoreFund(cheap, context).percentiles.cost).toBeGreaterThan(
      scoreFund(dear, context).percentiles.cost as number,
    );
    expect(scoreFund(cheap, context).score).toBeGreaterThan(scoreFund(dear, context).score as number);
  });

  it('scores the calmer fund higher', () => {
    const calm = covered('calm', 13, { ratios: { standardDeviation: 9 } });
    const wild = covered('wild', 13, { ratios: { standardDeviation: 24 } });
    const context = buildScoringContext([calm, wild, ...field()]);

    expect(scoreFund(calm, context).score).toBeGreaterThan(scoreFund(wild, context).score as number);
  });

  it('scores funds relative to their own peer group, not the whole universe', () => {
    // 7% is the best liquid fund and would be the worst small cap.
    const liquid = [5, 6, 7].map((r) =>
      covered(`liquid-${r}`, r, { category: 'Debt', subCategory: 'Liquid', expenseRatio: 1 - r / 10 }),
    );
    const smallCap = [18, 22, 26].map((r) => covered(`small-${r}`, r, { subCategory: 'Small Cap' }));
    const context = buildScoringContext([...liquid, ...smallCap]);

    expect(scoreFund(liquid[2], context).measuredScore).toBeGreaterThan(
      scoreFund(smallCap[0], context).measuredScore,
    );
  });
});

describe('profiles', () => {
  it('ranks a liquid fund on cost, not on return', () => {
    // Liquid-fund returns sit within a tenth of a point of each other; the
    // spread is mostly the fee. So the cheap fund wins even with the lowest
    // return, and return is not a scored signal at all.
    const liquid = (id: string, expenseRatio: number, oneYear: number) =>
      covered(id, 0, {
        category: 'Debt',
        subCategory: 'Liquid',
        expenseRatio,
        returns: { oneYear, threeYear: oneYear, fiveYear: oneYear },
      });
    const funds = [
      liquid('cheap', 0.07, 6.4),
      liquid('mid-1', 0.15, 6.5),
      liquid('mid-2', 0.18, 6.5),
      liquid('mid-3', 0.2, 6.5),
      liquid('dear', 0.31, 6.6),
    ];

    const ranked = rankFunds(funds);
    expect(ranked[0].id).toBe('cheap');
    expect(ranked[ranked.length - 1].id).toBe('dear');
    expect(ranked[0].breakdown.percentiles.consistency).toBeUndefined();
  });

  it('weighs cost above consistency for debt and the other way round for equity', () => {
    // Same two funds, filed under equity and then under debt: one has the
    // better record and the higher fee, the other the reverse.
    const pair = (overrides: Overrides) => [
      covered('record', 0, { ...overrides, expenseRatio: 1.2, returns: returnsFromPeriods(9, 9, 9) }),
      covered('cheap', 0, { ...overrides, expenseRatio: 0.3, returns: returnsFromPeriods(7, 7, 7) }),
    ];
    const winner = (funds: MutualFund[]) => {
      const context = buildScoringContext(funds);
      const [record, cheap] = funds.map((fund) => scoreFund(fund, context).measuredScore);
      return record > cheap ? 'record' : 'cheap';
    };

    expect(winner(pair({ category: 'Equity', subCategory: 'Flexi Cap' }))).toBe('record');
    expect(winner(pair({ category: 'Debt', subCategory: 'Corporate Bond' }))).toBe('cheap');
  });

  it('does not move the score with the riskometer band', () => {
    // Risk used to be a ±10% multiplier, which capped every equity fund near 85.
    const scoreAt = (risk: 'Low' | 'Very High') =>
      scoreIn(covered('target', 20, { riskMetrics: { risk } }), field()).score;

    expect(scoreAt('Very High')).toBe(scoreAt('Low'));
  });
});

describe('missing data', () => {
  it('gives no score to a fund with too little data, rather than a neutral one', () => {
    // This is the brand-new FoF with nothing but a rock-bottom expense ratio.
    // Scored on what it has it looks perfect; shrunk toward 50 it sorted above
    // established funds that had earned a 30. Neither is honest.
    const thin = makeFund({ id: 'thin', subCategory: 'Flexi Cap', expenseRatio: 0.06 });
    const breakdown = scoreIn(thin, field());

    expect(breakdown.measuredScore).toBeGreaterThan(90);
    expect(breakdown.coverage).toBeCloseTo(0.3, 6);
    expect(breakdown.hasSufficientData).toBe(false);
    expect(breakdown.score).toBeNull();
    // One reason for being unmeasurable, the most basic one, and always first.
    expect(breakdown.exclusions[0]).toBe('Under 1 year of history');
  });

  it('says how little data there is when that is what is missing', () => {
    // Three years of returns and nothing else: two thirds of the consistency
    // weight, and neither cost nor volatility.
    const bare = makeFund({
      id: 'bare',
      subCategory: 'Flexi Cap',
      returns: { oneYear: 12, threeYear: 12 },
    });
    const breakdown = scoreIn(bare, field());

    expect(breakdown.score).toBeNull();
    expect(breakdown.exclusions[0]).toBe('Only 33% of the scored data is published for it');
  });

  it('shrinks the score toward neutral for the signals it lacks', () => {
    const noVolatility = covered('target', 25, { ratios: {} });
    const breakdown = scoreIn(noVolatility, field());

    expect(breakdown.percentiles.volatility).toBeUndefined();
    expect(breakdown.coverage).toBeCloseTo(0.8, 6);
    expect(breakdown.score).toBeCloseTo(breakdown.measuredScore * 0.8 + 50 * 0.2, 1);
  });

  it('leaves a fully covered fund unshrunk', () => {
    const breakdown = scoreIn(covered('target', 25), field());

    expect(breakdown.coverage).toBe(1);
    expect(breakdown.confidence).toBe(1);
    expect(breakdown.score).toBeCloseTo(breakdown.measuredScore, 4);
  });

  it('reports zero coverage when nothing is available', () => {
    const breakdown = scoreIn(makeFund({ id: 'empty', subCategory: 'Flexi Cap' }), field());

    expect(breakdown.coverage).toBe(0);
    expect(breakdown.measuredScore).toBe(50);
    expect(breakdown.score).toBeNull();
  });

  it('reduces confidence when the peer group is too small to be meaningful', () => {
    const trio = [10, 12, 14].map((base) => covered(`trio-${base}`, base));
    const breakdown = scoreFund(trio[2], buildScoringContext(trio));

    expect(breakdown.confidence).toBeCloseTo(0.6, 6);
    expect(breakdown.score).toBeLessThan(breakdown.measuredScore);
  });

  it('sorts unscored funds last, not into the middle', () => {
    const thin = makeFund({ id: 'thin', subCategory: 'Flexi Cap', expenseRatio: 0.06 });
    const all = [thin, ...field()];
    const ranked = rankFunds(all, all, defaultWeights, { includeInsufficientData: true });

    expect(ranked[ranked.length - 1].id).toBe('thin');
  });

  it('treats NaN as missing', () => {
    const broken = covered('broken', 20, { expenseRatio: Number.NaN });
    expect(scoreIn(broken, field()).percentiles.cost).toBeUndefined();
  });

  it('compares numeric strings from the feed numerically', () => {
    // As strings "9" sorts above "10". As numbers 9% is the cheaper fund.
    const nine = covered('nine', 13, { expenseRatio: '9' as unknown as number });
    const ten = covered('ten', 13, { expenseRatio: '10' as unknown as number });
    const context = buildScoringContext([nine, ten, ...field()]);

    expect(scoreFund(nine, context).percentiles.cost).toBeGreaterThan(
      scoreFund(ten, context).percentiles.cost as number,
    );
  });

  it('treats non-numeric strings as missing rather than scoring them', () => {
    const junk = covered('junk', 20, { expenseRatio: 'NA' as unknown as number });
    expect(scoreIn(junk, field()).percentiles.cost).toBeUndefined();
  });

  it('ignores weights it does not recognise or cannot read', () => {
    const stale = { ...defaultWeights, sharpeRatio: 5, cost: 'x' } as never;
    const fund = covered('target', 20);
    const breakdown = scoreFund(fund, buildScoringContext([fund, ...field()], stale));

    expect(Object.keys(breakdown.percentiles).sort()).toEqual(['consistency', 'volatility']);
    expect(breakdown.coverage).toBe(1);
  });
});

describe('gates', () => {
  const exclusionsOf = (fund: MutualFund, peers: MutualFund[] = field()) =>
    scoreIn(fund, peers).exclusions;

  it('passes a fund with nothing against it', () => {
    expect(exclusionsOf(covered('target', 14))).toEqual([]);
  });

  it('keeps the score of a fund it screens out', () => {
    // Screened out is not the same as unmeasurable: the fund is still judged
    // against its peers, it just does not appear in a curated list.
    const breakdown = scoreIn(covered('small', 14, { aum: 120 }), field());

    expect(breakdown.exclusions).toHaveLength(1);
    expect(breakdown.hasSufficientData).toBe(true);
    expect(breakdown.score).not.toBeNull();
  });

  it('wants five years of returns from an equity fund', () => {
    const young = covered('young', 0, { returns: { oneYear: 20, threeYear: 20 } });
    expect(exclusionsOf(young)).toEqual(['Under 5 years of return history']);
  });

  it('wants only three years from a liquid fund', () => {
    const liquid = (id: string, returns: MutualFund['returns']) =>
      covered(id, 0, { category: 'Debt', subCategory: 'Liquid', returns });
    const peers = [1, 2, 3, 4].map((n) =>
      liquid(`peer-${n}`, { oneYear: 6, threeYear: 6, fiveYear: 6 }),
    );

    expect(exclusionsOf(liquid('three', { oneYear: 6, threeYear: 6 }), peers)).toEqual([]);
    expect(exclusionsOf(liquid('one', { oneYear: 6 }), peers)).toEqual([
      'Under 3 years of return history',
    ]);
  });

  it('screens out a fund that is too small, and says how small', () => {
    expect(exclusionsOf(covered('small', 14, { aum: 120 }))).toEqual([
      'Assets of ₹120 cr are under the ₹500 cr floor',
    ]);
  });

  it('does not hold an unknown AUM against a fund', () => {
    expect(exclusionsOf(covered('unknown', 14, { aum: undefined }))).toEqual([]);
    // The feed writes a missing size as 0, not as nothing.
    expect(exclusionsOf(covered('zero', 14, { aum: 0 }))).toEqual([]);
  });

  it('gives thematic funds with no recognised theme no peers at all', () => {
    // An IPO fund and an ethical fund share a label, not a strategy.
    const strays = ['Pioneer', 'Recently Listed IPO', 'Ethical', 'Services', 'Conglomerate'].map(
      (name, i) =>
        covered(`stray-${i}`, 10 + i, { schemeName: `X ${name} Fund`, subCategory: 'Thematic' }),
    );
    const breakdown = scoreFund(strays[0], buildScoringContext(strays));

    expect(breakdown.peerGroup).toBe('Thematic (other)');
    expect(breakdown.peerCount).toBe(0);
    expect(breakdown.periods).toEqual([]);
    expect(breakdown.score).toBeNull();
    expect(breakdown.exclusions[0]).toMatch(/too few funds .* to form a peer group/);
  });

  it('screens out the costliest quarter of the peer group', () => {
    expect(exclusionsOf(covered('dear', 14, { expenseRatio: 2.5 }))).toEqual([
      'Expense ratio of 2.50% is in the costliest quarter of Flexi Cap',
    ]);
  });

  it('screens out a fund behind its peers in every period', () => {
    const laggard = covered('laggard', 0, { returns: returnsFromPeriods(1, 1, 1) });
    expect(exclusionsOf(laggard)).toEqual([
      'Below the Flexi Cap median in each of the last three periods',
    ]);
  });

  it('does not call a fund a laggard for one bad period', () => {
    const uneven = covered('uneven', 0, { returns: returnsFromPeriods(1, 1, 40) });
    expect(exclusionsOf(uneven)).toEqual([]);
  });

  it('screens out an active fund that trailed the index fund you could have bought', () => {
    const indexFunds = [1, 2, 3].map((n) =>
      makeFund({
        id: `index-${n}`,
        schemeName: `AMC ${n} Nifty 500 Index Fund`,
        subCategory: 'Flexi Cap',
        benchmarkName: 'NIFTY 500 Total Return Index',
        expenseRatio: 0.2,
        returns: { oneYear: 12, threeYear: 12, fiveYear: 12 },
      }),
    );
    const peers = [...field(), ...indexFunds];

    const behind = covered('behind', 0, { returns: returnsFromPeriods(20, 20, -8) });
    const ahead = covered('ahead', 0, { returns: returnsFromPeriods(20, 20, 20) });

    expect(behind.returns.fiveYear).toBeLessThan(12);
    expect(exclusionsOf(behind, peers)).toEqual([
      expect.stringMatching(/^5Y return of \d+\.\d% trails the NIFTY 500 index funds \(12\.0%\)$/),
    ]);
    expect(exclusionsOf(ahead, peers)).toEqual([]);
  });

  it('screens out a locked-in scheme and keeps it away from open-ended peers', () => {
    const locked = covered('locked', 14, { lockInMonths: 60 });
    const breakdown = scoreIn(locked, field());

    expect(breakdown.peerGroup).toBe('Flexi Cap (lock-in)');
    expect(breakdown.exclusions).toContain('Locked in for 60 months');
  });

  it('does not treat the ELSS lock-in as a defect', () => {
    const elss = field({ subCategory: 'ELSS', lockInMonths: 36 });
    expect(scoreFund(elss[3], buildScoringContext(elss)).exclusions).toEqual([]);
  });

  it('does not rank credit-risk funds', () => {
    const creditRisk = field({ category: 'Debt', subCategory: 'Credit Risk' });
    const { exclusions } = scoreFund(creditRisk[7], buildScoringContext(creditRisk));

    expect(exclusions).toEqual([expect.stringMatching(/^Credit-risk funds are not ranked/)]);
  });

  it('screens out a debt fund yielding well above its peers', () => {
    const bond = (id: string, yieldToMaturity: number) =>
      covered(id, 14, {
        category: 'Debt',
        subCategory: 'Corporate Bond',
        portfolioMetrics: { yieldToMaturity },
      });
    const peers = [1, 2, 3, 4, 5].map((n) => bond(`peer-${n}`, 7));

    expect(exclusionsOf(bond('reaching', 8), peers)).toEqual([
      expect.stringMatching(/^Yield of 8\.00% is well above the Corporate Bond median of 7\.00%/),
    ]);
    expect(exclusionsOf(bond('in-line', 7.3), peers)).toEqual([]);
    // The feed reports some yields as fractions. 0.07 is not a 0.07% yield.
    expect(exclusionsOf(bond('fraction', 0.07), peers)).toEqual([]);
  });

  it('needs a real field before ranking a sector fund', () => {
    const banking = (id: string, base: number) =>
      covered(id, base, {
        subCategory: 'Sectoral',
        sectors: { equitySectors: { Financial: 95 } },
      });
    const three = [10, 12, 14].map((base) => banking(`bank-${base}`, base));
    const six = [10, 11, 12, 13, 14, 15].map((base) => banking(`bank-${base}`, base));

    expect(scoreFund(three[2], buildScoringContext(three)).exclusions).toEqual([
      'Only 3 comparable funds (Financial sector), too few for a rank to mean much',
    ]);
    expect(scoreFund(six[5], buildScoringContext(six)).exclusions).toEqual([]);
  });

  it('keeps screened-out funds out of a ranking unless asked for them', () => {
    const small = covered('small', 30, { aum: 120 });
    const all = [small, ...field()];

    expect(rankFunds(all).map((fund) => fund.id)).not.toContain('small');
    expect(
      rankFunds(all, all, defaultWeights, { includeInsufficientData: true }).map((fund) => fund.id),
    ).toContain('small');
  });

  it('explains a screened-out fund by its first reason', () => {
    const all = [covered('small', 30, { aum: 120 }), ...field()];
    const [small] = rankFunds(all.slice(0, 1), all, defaultWeights, {
      includeInsufficientData: true,
    });

    expect(describeStrengths(small)).toBe(
      'Not shortlisted: Assets of ₹120 cr are under the ₹500 cr floor',
    );
  });
});

describe('rankFunds', () => {
  it('assigns dense ascending ranks in descending score order', () => {
    const ranked = rankFunds(field());

    expect(ranked.map((fund) => fund.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(ranked[0].id).toBe('field-17');
    for (let i = 1; i < ranked.length; i++) {
      expect(ranked[i].score as number).toBeLessThanOrEqual(ranked[i - 1].score as number);
    }
  });

  it('keeps percentiles stable when ranking a subset against the full universe', () => {
    const universe = field();
    const full = rankFunds(universe, universe);
    const subset = rankFunds(universe.slice(0, 3), universe);

    for (const fund of subset) {
      expect(fund.score).toBe(full.find((f) => f.id === fund.id)!.score);
    }
  });

  it('breaks a tie on score by cost, then size, then name', () => {
    // With cost given no weight, expense ratio cannot move the score, so the
    // funds tie and the tie-break is all that orders them.
    const twin = (id: string, overrides: Overrides) =>
      covered(id, 14, { schemeName: id, ...overrides });
    const funds = [
      twin('b-large', { expenseRatio: 1, aum: 9000 }),
      twin('a-small', { expenseRatio: 1, aum: 2000 }),
      twin('c-small', { expenseRatio: 1, aum: 2000 }),
      twin('z-cheap', { expenseRatio: 0.4, aum: 600 }),
    ];
    const ranked = rankFunds(funds, funds, { consistency: 1, cost: 0, volatility: 0 });

    expect(ranked.map((fund) => fund.id)).toEqual(['z-cheap', 'b-large', 'a-small', 'c-small']);
  });
});

describe('shortlistFunds', () => {
  const band = (risk: 'Low' | 'Moderate' | 'High' | 'Very High' | undefined, subCategory: string) =>
    [10, 12, 14].map((base) =>
      covered(`${subCategory}-${base}`, base, {
        subCategory,
        riskMetrics: risk ? { risk } : {},
      }),
    );

  const universe = [
    ...band('Low', 'Low Band'),
    ...band('Moderate', 'Moderate Band'),
    ...band('High', 'High Band'),
    ...band('Very High', 'Very High Band'),
    ...band(undefined, 'Unrated Band'),
  ];

  it('includes only buckets at or below the stated tolerance', () => {
    const risks = (tolerance: 'Low' | 'Moderate' | 'High') =>
      new Set(shortlistFunds(universe, tolerance, 50).map((fund) => fund.riskMetrics.risk));

    expect(risks('Low')).toEqual(new Set(['Low']));
    expect(risks('Moderate')).toEqual(new Set(['Low', 'Moderate']));
    expect(risks('High')).toEqual(new Set(['Low', 'Moderate', 'High']));
  });

  it('admits unrated funds only at the widest tolerance', () => {
    const unrated = (tolerance: 'High' | 'Very High') =>
      shortlistFunds(universe, tolerance, 50).filter((fund) => !fund.riskMetrics.risk);

    expect(unrated('High')).toHaveLength(0);
    expect(unrated('Very High')).toHaveLength(3);
  });

  it('explains each pick in peer-relative terms rather than absolute thresholds', () => {
    for (const fund of shortlistFunds(universe, 'Very High', 50)) {
      expect(fund.reason).toMatch(/top \d+% of|Middle of the pack/);
    }
  });

  it('respects the limit', () => {
    expect(shortlistFunds(universe, 'Very High', 2)).toHaveLength(2);
  });

  it('leaves sector and thematic funds out of a cross-category list', () => {
    const sector = [10, 11, 12, 13, 14, 15].map((base) =>
      covered(`pharma-${base}`, base + 40, {
        subCategory: 'Sectoral',
        sectors: { equitySectors: { Healthcare: 95 } },
        riskMetrics: { risk: 'Low' },
      }),
    );
    const all = [...universe, ...sector];

    // They rank fine among themselves...
    expect(rankFunds(sector, all)).toHaveLength(6);
    // ...and are not offered next to diversified funds.
    expect(shortlistFunds(all, 'Very High', 50).some((fund) => fund.subCategory === 'Sectoral')).toBe(
      false,
    );
  });
});

describe('trackers', () => {
  /** Same-index trackers: returns differ by hundredths, which is the point. */
  const tracker = (id: string, overrides: Overrides = {}) =>
    makeFund({
      id,
      schemeName: `${id} Nifty 50 Index Fund Direct Growth`,
      subCategory: 'Large Cap',
      benchmarkName: 'NIFTY 50 Total Return Index',
      aum: 2000,
      expenseRatio: 0.2,
      returns: { oneYear: 10, threeYear: 12 },
      ...overrides,
    });

  const trackers = [
    tracker('cheap', { expenseRatio: 0.1, returns: { oneYear: 10.1, threeYear: 12.1 } }),
    tracker('middling'),
    tracker('dear', { expenseRatio: 0.6, returns: { oneYear: 9.6, threeYear: 11.6 } }),
  ];

  const activeFunds = [20, 25, 30].map((base) =>
    covered(`active-${base}`, base, { subCategory: 'Large Cap' }),
  );

  const universe = [...trackers, ...activeFunds];
  const context = buildScoringContext(universe);

  it('are ranked against funds on the same index, not against active funds', () => {
    const breakdown = scoreFund(trackers[0], context);

    expect(breakdown.kind).toBe('tracker');
    expect(breakdown.peerGroup).toBe('NIFTY 50 index');
    expect(breakdown.peerCount).toBe(3);
    // Every active fund returns twice as much; it must not matter.
    expect(breakdown.measuredScore).toBeGreaterThan(80);
    expect(scoreFund(activeFunds[0], context).peerCount).toBe(3);
  });

  it('are scored on tracking and cost only', () => {
    const breakdown = scoreFund(trackers[1], context);
    expect(Object.keys(breakdown.percentiles).sort()).toEqual(['cost', 'tracking1y', 'tracking3y']);

    // Volatility is the index's, not the fund's. Reporting one changes nothing.
    const withVolatility = trackers.map((fund) =>
      fund.id === 'dear' ? { ...fund, ratios: { standardDeviation: 2 } } : fund,
    );
    const rescored = scoreFund(
      withVolatility[2],
      buildScoringContext([...withVolatility, ...activeFunds]),
    );
    expect(rescored.score).toBe(scoreFund(trackers[2], context).score);
  });

  it('put the cheaper, closer tracker first', () => {
    const order = rankFunds(trackers, universe).map((fund) => fund.id);
    expect(order).toEqual(['cheap', 'middling', 'dear']);
  });

  it('need only one year of history', () => {
    const young = tracker('young', { returns: { oneYear: 10 } });
    expect(scoreFund(young, buildScoringContext([...universe, young])).exclusions).toEqual([]);
  });

  it('drop a fund whose return says it is not tracking that index', () => {
    const stray = tracker('stray', { returns: { oneYear: 14, threeYear: 12 } });
    const strayContext = buildScoringContext([...universe, stray]);
    const breakdown = scoreFund(stray, strayContext);

    expect(breakdown.score).toBeNull();
    expect(breakdown.exclusions).toEqual([
      expect.stringMatching(/^1Y return is \d\.\d points above the other NIFTY 50 index funds/),
    ]);
    expect(scoreFund(trackers[1], strayContext).exclusions).toEqual([]);
  });

  it('allow a wider gap when the index itself moved a long way', () => {
    // Silver returned about 65% in a year. A fund 2.4 points off that is
    // tracking it; the same gap on a 10% return is not.
    const silver = (id: string, oneYear: number) =>
      makeFund({
        id,
        schemeName: `${id} Silver ETF FoF Direct Growth`,
        subCategory: 'Silver',
        aum: 2000,
        expenseRatio: 0.3,
        returns: { oneYear },
      });
    const funds = [silver('a', 65), silver('b', 65.2), silver('c', 64.8), silver('wide', 67.4)];
    const silverContext = buildScoringContext(funds);

    expect(scoreFund(funds[3], silverContext).exclusions).toEqual([]);

    const stray = tracker('stray', { returns: { oneYear: 12.4, threeYear: 12 } });
    expect(scoreFund(stray, buildScoringContext([...universe, stray])).score).toBeNull();
  });

  it('say why when there is no 1Y return to check the tracking with', () => {
    // Three years of history, so not new, but nothing to compare over one year.
    // It used to get no score and no reason, and so passed every gate.
    const blank = tracker('blank', { returns: { threeYear: 12 } });
    const breakdown = scoreFund(blank, buildScoringContext([...universe, blank]));

    expect(breakdown.score).toBeNull();
    expect(breakdown.exclusions[0]).toMatch(/No 1Y return is published/);
  });

  it('cannot be ranked without knowing the index', () => {
    const unlabelled = [1, 2, 3].map((n) => tracker(`unlabelled-${n}`, { benchmarkName: null }));
    const breakdown = scoreFund(unlabelled[0], buildScoringContext(unlabelled));

    expect(breakdown.peerGroup).toBe('Large Cap index (benchmark unknown)');
    expect(breakdown.score).toBeNull();
    expect(breakdown.exclusions[0]).toMatch(/benchmark is not published/);
  });

  it('are screened out when alone on an index or too small', () => {
    const pair = [tracker('one'), tracker('two', { aum: 40 })];
    const pairContext = buildScoringContext(pair);

    expect(scoreFund(pair[0], pairContext).exclusions).toEqual([
      'Only 2 comparable funds (NIFTY 50 index), too few for a rank to mean much',
    ]);
    expect(scoreFund(pair[1], pairContext).exclusions).toContain(
      'Assets of ₹40 cr are under the ₹100 cr floor',
    );
  });
});

describe('calculateFundScore', () => {
  it('matches the context-based path for a single fund', () => {
    const funds = field();
    const viaContext = scoreFund(funds[1], buildScoringContext(funds, defaultWeights)).score;

    expect(viaContext).not.toBeNull();
    expect(calculateFundScore(funds[1], funds, defaultWeights)).toBe(viaContext);
  });
});
