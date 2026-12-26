import { useCallback, useMemo } from 'react';
import { useMutualFunds } from '@/hooks/useMutualFunds';
import { useScoringConfig } from '@/hooks/useScoringConfig';
import {
  buildScoringContext,
  rankFundsWithContext,
  scoreFund,
  type ScoreBreakdown,
  type ScoredFund,
  type ScoringContext,
  type ScoringWeights,
} from '@/utils/scoringEngine';
import { MutualFund } from '@/types/mutualFund';

interface SharedScores {
  universe: MutualFund[];
  weights: ScoringWeights;
  context: ScoringContext;
  breakdowns: Map<string, ScoreBreakdown>;
}

let shared: SharedScores | undefined;

/**
 * One scoring pass per (universe, weights), shared by every hook instance.
 *
 * Both inputs come from react-query, so their identities are the same in every
 * component. Without this, each FundCard on a page rebuilt the peer
 * distributions and re-scored the whole universe for itself.
 */
const scoresFor = (universe: MutualFund[], weights: ScoringWeights): SharedScores => {
  if (!shared || shared.universe !== universe || shared.weights !== weights) {
    const context = buildScoringContext(universe, weights);
    const breakdowns = new Map<string, ScoreBreakdown>();
    for (const fund of universe) {
      breakdowns.set(fund.id, scoreFund(fund, context));
    }
    shared = { universe, weights, context, breakdowns };
  }
  return shared;
};

/**
 * Scores are percentiles within a peer group, so they only mean anything
 * relative to the full universe. This hook builds the peer distributions once
 * from the *unfiltered* fund list and shares them, so that filtering the view
 * never shifts a fund's score.
 */
export const useFundScores = () => {
  const { data: universe = [], isLoading: fundsLoading } = useMutualFunds();
  const { weights, isLoading: weightsLoading } = useScoringConfig();

  const { context, breakdowns } = useMemo(() => scoresFor(universe, weights), [universe, weights]);

  const breakdownOf = useCallback(
    (fund: MutualFund): ScoreBreakdown => breakdowns.get(fund.id) ?? scoreFund(fund, context),
    [breakdowns, context],
  );

  const scoreOf = useCallback(
    (fund: MutualFund): number | null => breakdownOf(fund).score,
    [breakdownOf],
  );

  const rank = useCallback(
    (funds: MutualFund[]): ScoredFund[] => rankFundsWithContext(funds, context),
    [context],
  );

  /**
   * Ranking that keeps thin-data funds in the list. For browse surfaces where
   * hiding a fund the user searched for would be more confusing than showing it
   * with a "limited data" flag.
   */
  const rankIncludingThinData = useCallback(
    (funds: MutualFund[]): ScoredFund[] =>
      rankFundsWithContext(funds, context, { includeInsufficientData: true }),
    [context],
  );

  return {
    context,
    universe,
    weights,
    isLoading: fundsLoading || weightsLoading,
    breakdownOf,
    scoreOf,
    rank,
    rankIncludingThinData,
  };
};
