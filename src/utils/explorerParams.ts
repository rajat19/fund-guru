/**
 * The Explorer's screen state lives in the URL query string, so a screen can be
 * bookmarked, shared, and survives opening a fund and coming back.
 *
 * Filter params use the `MutualFundsFilters` key names verbatim. Defaults are
 * never written, so the bare `/explorer` URL is the default screen.
 */

import type { MutualFundsFilters } from '@/hooks/useMutualFunds';
import type { MutualFund } from '@/types/mutualFund';
import { formatCrore, formatPercent, formatRatio, formatReturn, type Maybe } from '@/utils/format';

const TEXT_FILTERS = ['searchTerm', 'category', 'subCategory', 'fundHouse', 'riskLevel'] as const;
const NUMBER_FILTERS = [
  'minTrackRecordYears',
  'minReturn',
  'minReturn3Y',
  'minReturn5Y',
  'maxExpenseRatio',
  'minAUM',
  'minSharpeRatio',
  'minAlpha',
] as const;

export const FILTER_KEYS: readonly string[] = [...TEXT_FILTERS, ...NUMBER_FILTERS];

export type SortDirection = 'asc' | 'desc';

export interface MetricColumn {
  field: string;
  label: string;
  /** Key into `metricInfo`, for the header tooltip. */
  metricKey: string;
  /** Direction a first click sorts in: best first. */
  defaultDir: SortDirection;
  value: (fund: MutualFund) => Maybe;
  format: (value: Maybe) => string;
  isReturn?: boolean;
}

/** Numeric columns, shared by the table, the card sort buttons and the sorter. */
export const METRIC_COLUMNS: MetricColumn[] = [
  { field: 'returns', label: '1Y', metricKey: 'oneYear', defaultDir: 'desc', value: (f) => f.returns?.oneYear, format: formatReturn, isReturn: true },
  { field: 'returns3Y', label: '3Y', metricKey: 'threeYear', defaultDir: 'desc', value: (f) => f.returns?.threeYear, format: formatReturn, isReturn: true },
  { field: 'returns5Y', label: '5Y', metricKey: 'fiveYear', defaultDir: 'desc', value: (f) => f.returns?.fiveYear, format: formatReturn, isReturn: true },
  { field: 'expenseRatio', label: 'Expense', metricKey: 'expenseRatio', defaultDir: 'asc', value: (f) => f.expenseRatio, format: formatPercent },
  { field: 'sharpeRatio', label: 'Sharpe', metricKey: 'sharpeRatio', defaultDir: 'desc', value: (f) => f.ratios?.sharpeRatio, format: formatRatio },
  { field: 'alpha', label: 'Alpha', metricKey: 'alpha', defaultDir: 'desc', value: (f) => f.ratios?.alpha, format: formatRatio },
  { field: 'aum', label: 'AUM', metricKey: 'aum', defaultDir: 'desc', value: (f) => f.aum, format: formatCrore },
];

/** Every sortable field with its label and first-click direction. */
export const SORT_OPTIONS: {
  field: string;
  label: string;
  defaultDir: SortDirection;
  metricKey?: string;
}[] = [
  { field: 'fundName', label: 'Fund', defaultDir: 'asc' },
  { field: 'peerScore', label: 'Peer Score', defaultDir: 'desc' },
  ...METRIC_COLUMNS,
];

export const DEFAULT_SORT = 'peerScore';
export const PAGE_SIZE = 50;
export const MAX_COMPARE = 4;

export interface ExplorerState {
  filters: MutualFundsFilters;
  sort: string;
  dir: SortDirection;
  /** 1-based. */
  page: number;
  compare: string[];
  /** Only set when the user forced cards on a wide screen. */
  view: 'cards' | undefined;
}

/** Tolerant by design: a hand-edited or stale URL degrades to defaults. */
export const parseExplorerParams = (params: URLSearchParams): ExplorerState => {
  const filters: Record<string, string | number> = {};
  for (const key of TEXT_FILTERS) {
    const value = params.get(key);
    if (value) filters[key] = value;
  }
  for (const key of NUMBER_FILTERS) {
    const raw = params.get(key);
    const value = raw === null || raw.trim() === '' ? Number.NaN : Number(raw);
    if (Number.isFinite(value)) filters[key] = value;
  }

  const sort = params.get('sort') ?? DEFAULT_SORT;
  const page = Number(params.get('page'));

  return {
    filters: filters as MutualFundsFilters,
    sort: SORT_OPTIONS.some((option) => option.field === sort) ? sort : DEFAULT_SORT,
    dir: params.get('dir') === 'asc' ? 'asc' : 'desc',
    page: Number.isInteger(page) && page > 1 ? page : 1,
    compare: (params.get('compare') ?? '').split(',').filter(Boolean).slice(0, MAX_COMPARE),
    view: params.get('view') === 'cards' ? 'cards' : undefined,
  };
};

/** Query string for linking into the Explorer with filters applied. */
export const filtersToSearch = (filters: MutualFundsFilters): string => {
  const params = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = (filters as Record<string, string | number | undefined>)[key];
    if (value !== undefined && value !== '') params.set(key, String(value));
  }
  return params.toString();
};
