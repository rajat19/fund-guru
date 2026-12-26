/**
 * Published files that enrich funds.json from sources other than Groww.
 *
 * Kept as separate files, each keyed by AMFI scheme code, for the same reason
 * holdings are: they have their own refresh cadence and their own failure modes,
 * and a failed AMFI or NAV sync must not be able to damage the main dataset.
 *
 *   data/amfi.json          `pnpm sync:amfi`  benchmark returns, TER, ISIN
 *   data/nav-metrics.json   `pnpm sync:nav`   rolling returns, drawdown, volatility
 *   data/closed-funds.json  `pnpm sync:nav`   plans that no longer exist
 */

/** Annualised percentages for 3Y and longer, absolute for 1Y. */
export interface HorizonReturns {
  y1: number | null;
  y3: number | null;
  y5: number | null;
  y10: number | null;
}

export interface AmfiFund {
  isin: string | null;
  /** Benchmark as filed with AMFI, e.g. "Nifty 100 TRI". */
  benchmark: string | null;
  /**
   * Direct-plan returns as of the dataset's `reportDate`.
   *
   * Compare benchmark returns against these, not against the Groww returns in
   * funds.json: the two files are synced on different days.
   */
  returns: HorizonReturns;
  benchmarkReturns: HorizonReturns;
  /** Direct plan, as published by AMFI. */
  informationRatio: HorizonReturns;
  /** Total expense ratio filed with AMFI, percent. */
  ter?: { direct: number | null; regular: number | null; asOf: string };
  /**
   * Scheme code of an index fund or ETF tracking the same benchmark.
   *
   * No free source publishes total-return index history, so the NAV of a tracker
   * stands in for it. That makes it an investable benchmark: it already carries
   * the tracker's expense ratio and tracking error.
   */
  proxyCode?: number;
}

export interface AmfiDataset {
  generatedAt: string;
  /** ISO date the returns are computed to. */
  reportDate: string;
  count: number;
  /** Keyed by scheme code, as a string because JSON object keys are strings. */
  funds: Record<string, AmfiFund>;
}

export const AMFI_PATH = 'data/amfi.json';

/** Distribution of every rolling return of one window length, in percent. */
export interface RollingStats {
  /** Number of windows, one per NAV date that has a full window behind it. */
  count: number;
  min: number;
  p25: number;
  median: number;
  p75: number;
  max: number;
  /** Share of windows that lost money, percent. */
  negativePct: number;
}

export interface NavMetrics {
  /** First and last NAV dates, ISO. `from` is the plan's real inception floor. */
  from: string;
  to: string;
  points: number;
  /** Computed from NAV to `to`: a cross-check on the feed's own return fields. */
  trailing: HorizonReturns;
  rolling: { y1?: RollingStats; y3?: RollingStats; y5?: RollingStats };
  maxDrawdown: {
    /** Negative percent, peak to trough. */
    pct: number;
    peak: string;
    trough: string;
    /** First date NAV regained the peak, or null if it has not. */
    recovered: string | null;
  };
  /** Annualised, percent, from weekly returns over the last three years. */
  volatility: number | null;
  downsideDeviation: number | null;
  /**
   * Up and down capture against `AmfiFund.proxyCode`, percent, over the last 36
   * common months. 100 means the fund moved as much as the tracker.
   */
  capture?: { up: number; down: number; months: number };
}

export interface NavMetricsDataset {
  generatedAt: string;
  count: number;
  funds: Record<string, NavMetrics>;
}

export const NAV_METRICS_PATH = 'data/nav-metrics.json';

/** A direct-growth plan that stopped publishing a NAV: closed, merged or matured. */
export interface ClosedFund {
  schemeCode: number;
  name: string;
  amc: string;
  category: string;
  metrics: NavMetrics;
}

export interface ClosedFundsDataset {
  generatedAt: string;
  count: number;
  funds: ClosedFund[];
}

export const CLOSED_FUNDS_PATH = 'data/closed-funds.json';
