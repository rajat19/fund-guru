import { MutualFund, RiskLevel } from '@/types/mutualFund';
import {
  fundKindOf,
  indexGroupKey,
  isSectorBet,
  peerGroupKey,
  trackerGroupOf,
  UNGROUPED_THEMATIC,
  type FundKind,
} from '@/utils/fundKind';
import { toNumber, type NumericLike } from '@/utils/number';
import { longestReturnHorizonYears, trackRecordOf, type TrackRecord } from '@/utils/trackRecord';

/**
 * Scoring model
 * -------------
 * Two stages, kept separate on purpose.
 *
 * **Gates** decide whether a fund belongs in a curated list at all. They are
 * yes/no questions about things that are knowable and durable — how much
 * history there is, how big the fund is, what it costs — and each failure is
 * reported as a sentence (`exclusions` on ScoreBreakdown).
 *
 * **The score** ranks what is left. Every signal is converted to a *percentile
 * within the fund's own peer group* (defined in utils/fundKind.ts) so that units
 * stop mattering and a weight of 0.3 genuinely means "30% of the decision".
 *
 * Three signals, because that is how many there are. The previous model
 * weighted eleven metrics, but nine of them were the same trailing return seen
 * from different angles: on the 2026-09 dataset the score had a 0.97 rank
 * correlation with the 3Y return alone, and the eleven carried about 1.7
 * independent signals between them. The three here measure different things
 * (pairwise rank correlations of +0.22, -0.35 and +0.10 on the same data):
 *
 *  1. **Consistency** — how the fund stood against its peers in each of three
 *     non-overlapping periods, rather than one trailing number that a single
 *     strong year can carry.
 *  2. **Cost** — the expense ratio, the one input known in advance.
 *  3. **Volatility** — a return ranking is partly a ranking of risk taken
 *     (+0.42 rank correlation between return and volatility inside a peer
 *     group), so lower volatility is scored separately.
 *
 * None of this is a forecast. On the same dataset nothing here predicted the
 * following year's ranking, and neither did the model it replaced; the gates and
 * signals are chosen because they are explainable and because cost is the best
 * documented predictor of fund outcomes, not because they were shown to work.
 */

/** Weights for actively managed equity funds. The only configurable set. */
export interface ScoringWeights {
  consistency: number;
  cost: number;
  volatility: number;
}

export const defaultWeights: ScoringWeights = {
  consistency: 0.5,
  cost: 0.3,
  volatility: 0.2,
};

export type MetricKey = 'consistency' | 'cost' | 'volatility' | 'tracking3y' | 'tracking1y';

export const METRIC_LABELS: Record<MetricKey, string> = {
  consistency: 'Consistency across periods',
  cost: 'Low expense ratio',
  volatility: 'Low volatility',
  // No "on the same index": the peer group is named next to these wherever they
  // are shown, and for gold, silver and target-maturity funds it is not an index.
  tracking3y: '3Y return',
  tracking1y: '1Y return',
};

type MetricWeights = Partial<Record<MetricKey, number>>;

/**
 * What kind of ranking problem a fund is. Different from FundKind: a liquid fund
 * and a small-cap fund are both 'active', and need opposite treatment.
 */
type Profile = 'equity' | 'hybrid' | 'debt' | 'cash' | 'tracker';

interface ProfileRules {
  /** Null means the configurable ScoringWeights apply. */
  weights: MetricWeights | null;
  /** Longest return horizon the fund must have, in years. */
  minHistoryYears: 1 | 3 | 5;
  /** Assets under management floor, in rupees crore. */
  minAumCr: number;
  /**
   * Funds needed in the peer group before the fund can appear in a ranked list.
   * Two is the floor for a percentile to exist at all; small groups are
   * otherwise handled by shrinking the score toward neutral.
   */
  minPeers: number;
  /** Exclude the costliest quarter of the peer group. */
  costGate?: boolean;
  /** Exclude funds below the peer median in every period. */
  laggardGate?: boolean;
  /** Exclude funds yielding well above their peers. */
  yieldGate?: boolean;
}

/**
 * The thresholds are judgement, not evidence: no study gives a rupee figure
 * below which a fund is too small. They are here in one table so they can be
 * argued with.
 *
 *  - **cash** (overnight to low duration, and arbitrage): the whole peer group's
 *    1Y returns span 0.1-0.2 points, about the spread of the expense ratios, so
 *    ranking on return is ranking on noise. Cost decides.
 *  - **debt**: cost first. Past return in debt persists (rank correlation +0.45
 *    between non-overlapping periods) but tracks yield, which is credit and
 *    duration risk rather than skill.
 *  - **hybrid**: volatility counts for more because funds in one sub-category
 *    hold very different amounts of equity (31-70% in Multi Asset Allocation),
 *    and raw return rewards whoever holds the most.
 *  - **tracker**: alpha, Sharpe and "beat the category" all measure distance
 *    from the index, which a tracker is built to have none of. Inside a
 *    same-index group the return percentile *is* the tracking difference. 5Y is
 *    left out because only one tracker in five has it.
 */
const PROFILE_RULES: Record<Profile, ProfileRules> = {
  equity: {
    weights: null,
    minHistoryYears: 5,
    minAumCr: 500,
    minPeers: 2,
    costGate: true,
    laggardGate: true,
  },
  hybrid: {
    weights: { consistency: 0.4, cost: 0.3, volatility: 0.3 },
    minHistoryYears: 5,
    minAumCr: 500,
    minPeers: 2,
    costGate: true,
  },
  debt: {
    weights: { consistency: 0.3, cost: 0.5, volatility: 0.2 },
    minHistoryYears: 5,
    minAumCr: 500,
    minPeers: 2,
    yieldGate: true,
  },
  cash: {
    weights: { cost: 0.8, volatility: 0.2 },
    minHistoryYears: 3,
    minAumCr: 1000,
    minPeers: 2,
    yieldGate: true,
  },
  tracker: {
    weights: { tracking3y: 0.4, tracking1y: 0.2, cost: 0.4 },
    minHistoryYears: 1,
    minAumCr: 100,
    minPeers: 3,
  },
};

const CASH_LIKE = new Set([
  'Overnight',
  'Liquid',
  'Money Market',
  'Ultra Short Duration',
  'Low Duration',
  'Arbitrage',
]);

const subCategoryOf = (fund: MutualFund): string => (fund.subCategory ?? '').trim();

const profileOf = (fund: MutualFund, kind: FundKind): Profile => {
  if (kind === 'tracker') return 'tracker';
  if (CASH_LIKE.has(subCategoryOf(fund))) return 'cash';
  if (fund.category === 'Debt') return 'debt';
  if (fund.category === 'Hybrid') return 'hybrid';
  return 'equity';
};

/**
 * Sector and thematic funds need a real field to be ranked in. Splitting them
 * by sector and theme is what makes their percentiles mean something, and it
 * also leaves some themes with two or three funds, where "best" is an accident.
 */
const MIN_SECTOR_PEERS = 5;

/** Costliest share of a peer group that the cost gate removes, in percent. */
const COSTLIEST_SHARE = 25;

/**
 * How far above the peer median a debt fund's yield may sit, in points. Yield
 * is the only risk proxy the feed carries for debt — no credit ratings, no
 * duration — and a fund out-yielding its peers by this much is taking credit or
 * duration risk they are not.
 */
const MAX_YIELD_OVER_PEERS = 0.5;

/**
 * A tracker whose 1Y return is further than this from the median of the funds
 * on its index is not tracking that index — the benchmark label is wrong, or
 * the tracking is. SEBI caps tracking error for equity index funds at 2%; this
 * is tighter because it is a gap between funds on the same index.
 *
 * The allowance is the larger of a fixed number of points and a share of the
 * median return, because a gap scales with the return: in a year silver returned
 * 65%, a fixed 1.5 points threw out three of ten silver funds that were
 * tracking it perfectly well.
 */
const TRACKER_MAX_GAP_POINTS = 1.5;
const TRACKER_MAX_GAP_SHARE = 0.05;

/**
 * The index fund an active fund has to have beaten: the cheap alternative that
 * was actually available. `indexReturns` is empty in the feed, so the bar is
 * the median return of the trackers on that index in the dataset.
 *
 * ponytail: a hand-kept map, and thin — one to three trackers have 5Y history
 * on each of these indices. Swap for the scheme's own benchmark return once
 * index data is ingested.
 */
const INDEX_FOR_GROUP: Record<string, string> = {
  'Large Cap': 'NIFTY 100',
  'Mid Cap': 'NIFTY MIDCAP 150',
  'Small Cap': 'NIFTY SMALLCAP 250',
  'Flexi Cap': 'NIFTY 500',
  'Multi Cap': 'NIFTY 500',
  ELSS: 'NIFTY 500',
  'Value Oriented': 'NIFTY 500',
  'Large & MidCap': 'NIFTY LARGE MIDCAP 250',
  'Financial sector': 'NIFTY BANK',
  'Technology sector': 'NIFTY IT',
  'Healthcare sector': 'NIFTY PHARMA',
};

const mean = (values: number[]): number =>
  values.reduce((sum, v) => sum + v, 0) / values.length;

const medianOfSorted = (sorted: number[]): number => {
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Coerces a feed value to a usable number, or null.
 *
 * Not just a null check: the feed also emits numeric strings, and a string
 * flowing into the percentile comparisons would sort lexically ("9" > "10")
 * rather than numerically, which is worse than crashing because it is silent.
 */
const usable = (value: NumericLike): number | null => toNumber(value);

/**
 * Annualised return over the earlier part of a longer window: given a 5Y and a
 * 3Y CAGR measured to the same date, the return over years 4-5 back.
 */
const annualisedBetween = (
  longReturn: number | null,
  longYears: number,
  shortReturn: number | null,
  shortYears: number,
): number | null => {
  if (longReturn == null || shortReturn == null) return null;
  const long = (1 + longReturn / 100) ** longYears;
  const short = (1 + shortReturn / 100) ** shortYears;
  if (!(long > 0) || !(short > 0)) return null;
  return ((long / short) ** (1 / (longYears - shortYears)) - 1) * 100;
};

/** Raw values a peer distribution is kept for. */
type SignalKey =
  | 'oneYear'
  | 'threeYear'
  | 'fiveYear'
  | 'middle'
  | 'early'
  | 'cost'
  | 'volatility'
  | 'yield';

const signalsOf = (fund: MutualFund): Partial<Record<SignalKey, number>> => {
  const oneYear = usable(fund.returns.oneYear);
  const threeYear = usable(fund.returns.threeYear);
  const fiveYear = usable(fund.returns.fiveYear);
  const ytm = usable(fund.portfolioMetrics.yieldToMaturity);

  const raw: Record<SignalKey, number | null> = {
    oneYear,
    threeYear,
    fiveYear,
    middle: annualisedBetween(threeYear, 3, oneYear, 1),
    early: annualisedBetween(fiveYear, 5, threeYear, 3),
    cost: usable(fund.expenseRatio),
    volatility: usable(fund.ratios.standardDeviation),
    // The feed mixes fractions (0.07) in with percentages (6.5) for this field.
    // A yield under 1% is not a real debt-fund yield, so it is read as missing.
    yield: ytm != null && ytm >= 1 ? ytm : null,
  };

  const signals: Partial<Record<SignalKey, number>> = {};
  for (const [key, value] of Object.entries(raw) as Array<[SignalKey, number | null]>) {
    if (value != null) signals[key] = value;
  }
  return signals;
};

/**
 * The three non-overlapping periods behind the consistency signal. They come
 * from the 1Y/3Y/5Y CAGRs the feed already carries, so no NAV history is
 * needed, and they are close to independent of each other (rank correlations
 * of -0.08 to +0.12 among active diversified equity funds) — which is the point:
 * three readings rather than one number counted three times.
 */
const PERIODS: Array<{ key: SignalKey; label: string }> = [
  { key: 'oneYear', label: 'Last year' },
  { key: 'middle', label: 'Years 2-3 back' },
  { key: 'early', label: 'Years 4-5 back' },
];

/**
 * Periods needed before there is a consistency signal at all. One period is a
 * single trailing return, which is exactly what the signal exists to avoid
 * leaning on.
 */
const MIN_PERIODS = 2;

export interface PeriodStanding {
  label: string;
  /** Annualised return over the period, in percent. */
  annualisedReturn: number;
  /** Percentile of that return within the peer group, 0-100. */
  percentile: number;
}

export { peerGroupKey };

/** Sorted ascending values per signal, per peer group. */
type PeerDistributions = Map<string, Partial<Record<SignalKey, number[]>>>;

export interface ScoringContext {
  weights: ScoringWeights;
  distributions: PeerDistributions;
  /** Number of funds seen per peer group, for reporting. */
  peerCounts: Map<string, number>;
}

/**
 * Neutral percentile. A signal we cannot measure is assumed average rather than
 * ignored — see the coverage discussion on `scoreFund`.
 */
const NEUTRAL_PERCENTILE = 50;

/**
 * Minimum share of total weight a fund must have data for before it is given a
 * score at all.
 */
export const MIN_RANKING_COVERAGE = 0.4;

/**
 * Peer groups smaller than this make percentiles meaningless — being "top 33%"
 * of three funds says nothing. Treated as reduced confidence.
 */
const MIN_MEANINGFUL_PEER_COUNT = 5;

export interface ScoreBreakdown {
  /**
   * The ranking number, 0-100, or null when the fund cannot be measured.
   *
   * Null rather than a number near 50: a neutral-looking score sorted
   * unmeasured funds above measured ones that had earned a low score, and read
   * as "average" when the honest statement is "unknown".
   */
  score: number | null;
  /**
   * Score over the signals that actually had data, before shrinkage. Useful for
   * comparing two funds in one peer group; dangerous to rank on.
   */
  measuredScore: number;
  /** Per-signal percentile within peer group. Missing signals are absent. */
  percentiles: Partial<Record<MetricKey, number>>;
  /** Standing in each non-overlapping period, most recent first. */
  periods: PeriodStanding[];
  /** Fraction of total weight that had data behind it (0-1). */
  coverage: number;
  /**
   * How much of `measuredScore`'s distance from neutral survived shrinkage
   * (0-1). Combines coverage with peer-group size.
   */
  confidence: number;
  /** Whether there is enough data to measure the fund against its peers. */
  hasSufficientData: boolean;
  /**
   * Why the fund is kept out of curated rankings, one sentence each. Empty
   * means it passed every gate. A fund can be measurable and still excluded —
   * too small, too costly, too young — and it keeps its score when it is. When
   * the fund cannot be measured (`hasSufficientData` false), the reason for that
   * is always the first entry.
   */
  exclusions: string[];
  /** How much history the fund has, and where that figure came from. */
  trackRecord: TrackRecord;
  /** Tracker, fund-of-funds or active — decides the peer group. */
  kind: FundKind;
  peerGroup: string;
  peerCount: number;
}

/** Index of the first element >= value in a sorted ascending array. */
const lowerBound = (sorted: number[], value: number): number => {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] < value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

/** Index of the first element > value in a sorted ascending array. */
const upperBound = (sorted: number[], value: number): number => {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid] <= value) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

/**
 * Percentile of `value` within `sorted`, on 0-100, splitting ties so that a
 * value equal to every peer lands at 50 rather than 0 or 100.
 */
export const percentileRank = (sorted: number[], value: number): number => {
  if (sorted.length <= 1) return 50;
  const below = lowerBound(sorted, value);
  const atOrBelow = upperBound(sorted, value);
  const ties = atOrBelow - below;
  return ((below + ties / 2) / sorted.length) * 100;
};

/**
 * Precompute peer distributions once for the whole universe. Build this from
 * the *unfiltered* fund list — if you build it from a filtered list the
 * percentiles shift every time the user changes a filter.
 */
export const buildScoringContext = (
  funds: MutualFund[],
  weights: ScoringWeights = defaultWeights,
): ScoringContext => {
  const distributions: PeerDistributions = new Map();
  const peerCounts = new Map<string, number>();

  for (const fund of funds) {
    const key = peerGroupKey(fund);
    peerCounts.set(key, (peerCounts.get(key) ?? 0) + 1);

    let group = distributions.get(key);
    if (!group) {
      group = {};
      distributions.set(key, group);
    }

    for (const [signal, value] of Object.entries(signalsOf(fund)) as Array<[SignalKey, number]>) {
      (group[signal] ??= []).push(value);
    }
  }

  for (const group of distributions.values()) {
    for (const values of Object.values(group)) {
      values?.sort((a, b) => a - b);
    }
  }

  return { weights, distributions, peerCounts };
};

const formatCrore = (value: number): string => `₹${Math.round(value).toLocaleString('en-IN')} cr`;

/**
 * Score a single fund against a prebuilt context.
 *
 * Missing data and coverage
 * -------------------------
 * Renormalising purely over available weight — scoring a fund only on what it
 * has — rewards having less data, because the signals that would have dragged
 * it down are not counted. So an unmeasurable signal is treated as **average**:
 *
 *     score = measuredScore * confidence + 50 * (1 - confidence)
 *
 * Confidence also accounts for peer-group size, because "top third of three
 * funds" is not information. Below MIN_RANKING_COVERAGE there is no score.
 */
export const scoreFund = (fund: MutualFund, context: ScoringContext): ScoreBreakdown => {
  const { distributions, peerCounts } = context;
  const kind = fundKindOf(fund);
  const rules = PROFILE_RULES[profileOf(fund, kind)];
  const weights: MetricWeights = rules.weights ?? context.weights;
  const key = peerGroupKey(fund);
  // Thematic funds no theme claimed share a label, not a strategy. They are
  // given no peers rather than percentiles against each other.
  const ungrouped = key === UNGROUPED_THEMATIC;
  const group = (ungrouped ? undefined : distributions.get(key)) ?? {};
  const peerCount = ungrouped ? 0 : (peerCounts.get(key) ?? 0);
  const signals = signalsOf(fund);

  const percentileOf = (signal: SignalKey): number | null => {
    const value = signals[signal];
    const distribution = group[signal];
    return value == null || !distribution?.length ? null : percentileRank(distribution, value);
  };
  /** For signals where a lower raw value is the better outcome. */
  const inverted = (signal: SignalKey): number | null => {
    const percentile = percentileOf(signal);
    return percentile == null ? null : 100 - percentile;
  };

  const periods: PeriodStanding[] = PERIODS.flatMap(({ key: signal, label }) => {
    const percentile = percentileOf(signal);
    return percentile == null
      ? []
      : [{ label, annualisedReturn: signals[signal] as number, percentile }];
  });

  const measured: Record<MetricKey, number | null> = {
    consistency:
      periods.length >= MIN_PERIODS ? mean(periods.map((p) => p.percentile)) : null,
    cost: inverted('cost'),
    volatility: inverted('volatility'),
    tracking3y: percentileOf('threeYear'),
    tracking1y: percentileOf('oneYear'),
  };

  const percentiles: Partial<Record<MetricKey, number>> = {};
  let weightedSum = 0;
  let usedWeight = 0;
  let totalWeight = 0;

  for (const [metric, rawWeight] of Object.entries(weights) as Array<[MetricKey, NumericLike]>) {
    // Weights can come from a stored config, so they get the same suspicion as
    // feed values. An unknown key is skipped rather than trusted.
    const weight = toNumber(rawWeight) ?? 0;
    if (!(weight > 0) || !(metric in measured)) continue;
    totalWeight += weight;

    const percentile = measured[metric];
    if (percentile == null) continue;

    // A missing period is a missing third of the consistency signal, so it is
    // left out of the measured weight and shrinks the score toward neutral like
    // any other gap. Counting two periods as the whole signal made a short
    // history look better than a long one.
    const backed = metric === 'consistency' ? (weight * periods.length) / PERIODS.length : weight;
    percentiles[metric] = percentile;
    weightedSum += percentile * backed;
    usedWeight += backed;
  }

  const measuredScore = usedWeight > 0 ? weightedSum / usedWeight : NEUTRAL_PERCENTILE;
  const coverage = totalWeight > 0 ? usedWeight / totalWeight : 0;

  // A group of 1 gives percentileRank no signal at all; below the threshold,
  // scale confidence down proportionally rather than cutting off sharply.
  const peerConfidence = Math.min(1, peerCount / MIN_MEANINGFUL_PEER_COUNT);
  const confidence = coverage * peerConfidence;
  const shrunk = measuredScore * confidence + NEUTRAL_PERCENTILE * (1 - confidence);

  const track = trackRecordOf(fund);

  // --- Can it be measured at all? -------------------------------------------

  /**
   * The one reason the fund cannot be placed against its peers, or null when it
   * can. Every way of being unmeasurable returns a sentence, so a fund is never
   * left with no score and no explanation.
   */
  const whyUnmeasurable = (): string | null => {
    if (ungrouped) {
      return 'Its theme is shared by too few funds in the dataset to form a peer group';
    }
    if (kind === 'tracker' && trackerGroupOf(fund) == null) {
      return 'Its benchmark is not published, so it cannot be compared with funds on the same index';
    }
    if (track.isNew) return 'Under 1 year of history';
    if (peerCount < 2) return 'No comparable fund in the dataset';

    // A tracker is only comparable when its return says it really is tracking
    // what its peers track.
    if (kind === 'tracker') {
      const oneYear = signals.oneYear;
      if (oneYear == null || !group.oneYear?.length) {
        return 'No 1Y return is published, so its tracking cannot be checked against its peers';
      }
      const median = medianOfSorted(group.oneYear);
      const gap = oneYear - median;
      const allowed = Math.max(TRACKER_MAX_GAP_POINTS, Math.abs(median) * TRACKER_MAX_GAP_SHARE);
      if (Math.abs(gap) > allowed) {
        return `1Y return is ${Math.abs(gap).toFixed(1)} points ${gap > 0 ? 'above' : 'below'} the other ${key} funds, so it is not tracking that index or is mislabelled`;
      }
    }

    // Cost and volatility alone are not a standing: where returns are part of
    // the score, they have to be there.
    if ((toNumber(weights.consistency) ?? 0) > 0 && measured.consistency == null) {
      return 'Returns are published for fewer than two periods, so its standing over time cannot be measured';
    }
    if (coverage < MIN_RANKING_COVERAGE) {
      return `Only ${Math.round(coverage * 100)}% of the scored data is published for it`;
    }
    return null;
  };

  const unmeasurable = whyUnmeasurable();
  const hasSufficientData = unmeasurable == null;
  const exclusions: string[] = unmeasurable == null ? [] : [unmeasurable];

  const history = longestReturnHorizonYears(fund);
  if (!track.isNew && history < rules.minHistoryYears) {
    exclusions.push(
      `Under ${rules.minHistoryYears} year${rules.minHistoryYears === 1 ? '' : 's'} of return history`,
    );
  }

  const minPeers = isSectorBet(fund) && kind === 'active' ? MIN_SECTOR_PEERS : rules.minPeers;
  if (peerCount >= 2 && peerCount < minPeers) {
    exclusions.push(
      `Only ${peerCount} comparable funds (${key}), too few for a rank to mean much`,
    );
  }

  // --- Does it belong in a curated list? ------------------------------------

  const sub = subCategoryOf(fund);

  if (kind !== 'tracker' && fund.lockInMonths && sub !== 'ELSS') {
    exclusions.push(`Locked in for ${fund.lockInMonths} months`);
  }

  if (sub === 'Credit Risk') {
    exclusions.push(
      'Credit-risk funds are not ranked: their return is payment for default risk that trailing numbers do not show',
    );
  }

  // Unknown AUM is not a failure; a missing field should not condemn a fund.
  // The feed writes a missing size as 0, so 0 is unknown too.
  const aum = usable(fund.aum);
  if (aum != null && aum > 0 && aum < rules.minAumCr) {
    exclusions.push(`Assets of ${formatCrore(aum)} are under the ${formatCrore(rules.minAumCr)} floor`);
  }

  if (rules.costGate && measured.cost != null && measured.cost < COSTLIEST_SHARE) {
    exclusions.push(
      `Expense ratio of ${(signals.cost as number).toFixed(2)}% is in the costliest quarter of ${key}`,
    );
  }

  if (
    rules.laggardGate &&
    periods.length === PERIODS.length &&
    periods.every((p) => p.percentile < NEUTRAL_PERCENTILE)
  ) {
    exclusions.push(`Below the ${key} median in each of the last three periods`);
  }

  // Did active management pay for itself? Compared at the longest horizon the
  // index funds have, so a young set of trackers does not disable the gate.
  const index = kind === 'active' ? INDEX_FOR_GROUP[key] : undefined;
  if (index) {
    const trackers = distributions.get(indexGroupKey(index));
    for (const [signal, label] of [
      ['fiveYear', '5Y'],
      ['threeYear', '3Y'],
    ] as const) {
      const own = signals[signal];
      const peers = trackers?.[signal];
      if (own == null || !peers?.length) continue;

      const bar = medianOfSorted(peers);
      if (own < bar) {
        exclusions.push(
          `${label} return of ${own.toFixed(1)}% trails the ${index} index funds (${bar.toFixed(1)}%)`,
        );
      }
      break;
    }
  }

  if (rules.yieldGate && signals.yield != null && group.yield?.length) {
    const median = medianOfSorted(group.yield);
    if (signals.yield > median + MAX_YIELD_OVER_PEERS) {
      exclusions.push(
        `Yield of ${signals.yield.toFixed(2)}% is well above the ${key} median of ${median.toFixed(2)}%, which is extra credit or duration risk`,
      );
    }
  }

  return {
    score: hasSufficientData ? Math.round(Math.max(0, Math.min(100, shrunk)) * 100) / 100 : null,
    measuredScore: Math.round(measuredScore * 100) / 100,
    percentiles,
    periods,
    coverage,
    confidence,
    hasSufficientData,
    exclusions,
    trackRecord: track,
    kind,
    peerGroup: key,
    peerCount,
  };
};

/**
 * Convenience wrapper for scoring one fund against one universe. Prefer
 * `buildScoringContext` + `scoreFund` when scoring many funds — this rebuilds
 * the peer distributions on every call.
 */
export const calculateFundScore = (
  fund: MutualFund,
  universe: MutualFund[],
  weights: ScoringWeights = defaultWeights,
): number | null => scoreFund(fund, buildScoringContext(universe, weights)).score;

export type ScoredFund = MutualFund & {
  score: number | null;
  rank: number;
  breakdown: ScoreBreakdown;
};

export interface RankOptions {
  /**
   * Include funds that failed a gate or cannot be measured. Default false,
   * because a curated list is exactly the funds that passed. Set true for
   * browse surfaces like the explorer, where hiding a fund the user searched
   * for would be more confusing than showing why it is not ranked.
   */
  includeInsufficientData?: boolean;
}

const orInfinity = (value: NumericLike): number => toNumber(value) ?? Infinity;

/**
 * Best first. Ties go to the cheaper fund, then the larger one, then the name
 * so the order is deterministic. Unscored funds sort last.
 */
const byRank = (a: ScoredFund, b: ScoredFund): number =>
  (b.score ?? -1) - (a.score ?? -1) ||
  orInfinity(a.expenseRatio) - orInfinity(b.expenseRatio) ||
  (toNumber(b.aum) ?? 0) - (toNumber(a.aum) ?? 0) ||
  a.schemeName.localeCompare(b.schemeName);

export const rankFundsWithContext = (
  funds: MutualFund[],
  context: ScoringContext,
  options: RankOptions = {},
): ScoredFund[] =>
  funds
    .map((fund) => {
      const breakdown = scoreFund(fund, context);
      return { ...fund, score: breakdown.score, breakdown, rank: 0 };
    })
    .filter((fund) => options.includeInsufficientData || fund.breakdown.exclusions.length === 0)
    .sort(byRank)
    .map((fund, index) => ({ ...fund, rank: index + 1 }));

/**
 * Rank `funds` using peer distributions from `universe`.
 *
 * Pass the full fund list as `universe` and a subset as `funds` to rank a
 * filtered view without distorting the percentiles.
 */
export const rankFunds = (
  funds: MutualFund[],
  universe: MutualFund[] = funds,
  weights: ScoringWeights = defaultWeights,
  options: RankOptions = {},
): ScoredFund[] =>
  rankFundsWithContext(funds, buildScoringContext(universe, weights), options);

/**
 * A score is a position inside one peer group, so a list that mixes groups is
 * a list of "best at what it does". That is fine for diversified funds and
 * wrong for sector and thematic ones, where it would read as an endorsement of
 * the sector. They stay out of every cross-category list.
 */
export const acrossCategories = (funds: MutualFund[]): MutualFund[] =>
  funds.filter((fund) => !isSectorBet(fund));

export const getTopFundsByCategory = (
  funds: MutualFund[],
  category: MutualFund['category'],
  limit = 3,
  weights: ScoringWeights = defaultWeights,
): ScoredFund[] => {
  const context = buildScoringContext(funds, weights);
  const categoryFunds = acrossCategories(funds).filter((fund) => fund.category === category);
  return rankFundsWithContext(categoryFunds, context).slice(0, limit);
};

/**
 * Risk buckets a user with a given tolerance is willing to hold. Risk is a
 * filter here and nowhere a multiplier: the score used to be tilted ±10% by
 * riskometer bucket, which capped every equity fund near 85 and filled the top
 * of any universe-wide list with debt funds.
 */
const ALLOWED_RISK: Record<RiskLevel, RiskLevel[]> = {
  Low: ['Low'],
  Moderate: ['Low', 'Moderate'],
  High: ['Low', 'Moderate', 'High'],
  'Very High': ['Low', 'Moderate', 'High', 'Very High'],
};

export type ShortlistedFund = ScoredFund & { reason: string };

/**
 * Funds from `funds` that fit `riskTolerance`, ranked. Named "shortlist"
 * rather than "recommendations" deliberately: this is a filter over public
 * data, not advice.
 */
export const shortlistFunds = (
  funds: MutualFund[],
  riskTolerance: RiskLevel,
  limit = 5,
  weights: ScoringWeights = defaultWeights,
): ShortlistedFund[] => {
  const context = buildScoringContext(funds, weights);
  const allowed = new Set(ALLOWED_RISK[riskTolerance] ?? ALLOWED_RISK['Very High']);

  const eligible = acrossCategories(funds).filter((fund) => {
    const risk = fund.riskMetrics.risk;
    // Funds with no riskometer reading are kept only for the widest tolerance.
    if (!risk) return riskTolerance === 'Very High';
    return allowed.has(risk);
  });

  return rankFundsWithContext(eligible, context)
    .slice(0, limit)
    .map((fund) => ({ ...fund, reason: describeStrengths(fund) }));
};

/**
 * Describes *why* a fund ranked where it did, using its own percentiles rather
 * than hardcoded thresholds — a 12% return means something very different in a
 * liquid fund than in a small-cap fund.
 */
export const describeStrengths = (fund: ScoredFund, limit = 3): string => {
  const { exclusions, percentiles, peerGroup } = fund.breakdown;
  if (exclusions.length > 0) return `Not shortlisted: ${exclusions[0]}`;

  const strengths = Object.entries(percentiles)
    .filter(([, percentile]) => percentile >= 75)
    .sort(([, a], [, b]) => b - a)
    .slice(0, limit)
    .map(([key, percentile]) => {
      const label = METRIC_LABELS[key as MetricKey];
      return `${label} in the top ${Math.max(1, Math.round(100 - percentile))}% of ${peerGroup}`;
    });

  if (strengths.length === 0) {
    return `Middle of the pack across ${peerGroup} on every tracked signal`;
  }

  return strengths.join('; ');
};
