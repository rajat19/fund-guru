import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useMutualFunds, DEFAULT_MIN_TRACK_RECORD_YEARS } from '@/hooks/useMutualFunds';
import { TRACK_RECORD_PRESETS } from '@/utils/trackRecord';
import { useFundScores } from '@/hooks/useFundScores';
import { useIsMobile } from '@/hooks/use-mobile';
import { getLoadedDatasetGeneratedAt } from '@/services/firebaseService';
import { getCategoryColor, getRiskColor } from '@/utils/colors';
import {
  formatCrore,
  formatDate,
  formatPercent,
  formatRatio,
  formatReturn,
  maxOf,
  minOf,
  sortValue,
} from '@/utils/format';
import {
  DEFAULT_SORT,
  FILTER_KEYS,
  MAX_COMPARE,
  METRIC_COLUMNS,
  PAGE_SIZE,
  SORT_OPTIONS,
  parseExplorerParams,
} from '@/utils/explorerParams';
import { FundCard } from './FundCard';
import { FundTable } from './FundTable';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Separator } from '@/components/ui/separator';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Search,
  SlidersHorizontal,
  BarChart3,
  TrendingUp,
  Shield,
  DollarSign,
  SortAsc,
  SortDesc,
  GitCompare,
  LayoutGrid,
  Table2,
} from 'lucide-react';
import { schemeLabel } from '@/utils/schemeName';
import { metricInfoFor } from '@/utils/metricInfo';
import { DirectionHint, MetricInfoTip } from '@/components/MetricInfoTip';
import { TooltipProvider } from '@/components/ui/tooltip';
import { MutualFund } from '@/types/mutualFund';

type UrlInputProps = Omit<React.ComponentProps<typeof Input>, 'value' | 'onChange'> & {
  value: string;
  onCommit: (value: string) => void;
};

/**
 * Input that owns its text while focused and mirrors `value` otherwise.
 *
 * The URL is the source of truth for the screen, but router updates are React
 * transitions, and a controlled input fed from a transition drops characters
 * and jumps the caret. So typing is local, and the URL only overwrites the box
 * when the user is not in it (Clear filters, a nav link, back/forward).
 */
function UrlInput({ value, onCommit, ...props }: UrlInputProps) {
  const [draft, setDraft] = useState(value);
  const focused = useRef(false);

  useEffect(() => {
    if (!focused.current) setDraft(value);
  }, [value]);

  return (
    <Input
      {...props}
      value={draft}
      onFocus={() => {
        focused.current = true;
      }}
      onBlur={() => {
        focused.current = false;
        setDraft(value);
      }}
      onChange={(e) => {
        setDraft(e.target.value);
        onCommit(e.target.value);
      }}
    />
  );
}

const NUMBER_FILTERS = [
  { key: 'minReturn', label: 'Min 1Y Return (%)', placeholder: '0' },
  { key: 'minReturn3Y', label: 'Min 3Y Return (%)', placeholder: '0' },
  { key: 'minReturn5Y', label: 'Min 5Y Return (%)', placeholder: '0' },
  { key: 'maxExpenseRatio', label: 'Max Expense Ratio (%)', placeholder: '2.0', step: '0.1' },
  { key: 'minSharpeRatio', label: 'Min Sharpe Ratio', placeholder: '1.0', step: '0.1' },
  { key: 'minAlpha', label: 'Min Alpha', placeholder: '0', step: '0.1' },
  { key: 'minAUM', label: 'Min AUM (Cr)', placeholder: '500' },
] as const;

export function FundExplorer() {
  // Filters, sort, page and compare selection all live in the query string.
  const [params, setParams] = useSearchParams();
  const { filters, sort, dir, page, compare, view } = useMemo(
    () => parseExplorerParams(params),
    [params],
  );
  const [showComparison, setShowComparison] = useState(false);
  // Undefined until the user touches it: open on desktop, collapsed on mobile.
  const [filtersOpen, setFiltersOpen] = useState<boolean>();
  const isMobile = useIsMobile();
  const resultsRef = useRef<HTMLDivElement>(null);

  const { data: allFunds = [], isLoading, error } = useMutualFunds(filters);
  const { universe, breakdownOf } = useFundScores();

  // From the unfiltered universe, so picking one house does not empty the list.
  const fundHouses = useMemo(() => Array.from(new Set(universe.map(f => f.fundHouse))).filter(Boolean).sort((a, b) => a.localeCompare(b)), [universe]);
  const subCategories = useMemo(() => Array.from(new Set(universe.map(f => f.subCategory))).filter(Boolean).sort((a, b) => a.localeCompare(b)), [universe]);

  const sortedFunds = useMemo(() => {
    const sign = dir === 'desc' ? -1 : 1;
    const column = METRIC_COLUMNS.find((c) => c.field === sort);
    // Peer Score is precomputed against the full universe, so filtering never moves it.
    // A thin-data score is shrunk toward 50, which would otherwise outrank real
    // low scores, so it sorts as missing: last, whatever the direction.
    const peerScore = (fund: MutualFund) => {
      const breakdown = breakdownOf(fund);
      return breakdown.hasSufficientData ? breakdown.score : null;
    };
    const key = (fund: MutualFund) =>
      sortValue(column ? column.value(fund) : peerScore(fund), dir);

    return [...allFunds].sort((a, b) =>
      sort === 'fundName'
        ? sign * a.schemeName.localeCompare(b.schemeName)
        : // Ties, and missing vs missing (Infinity - Infinity is NaN), fall back
          // to the better Peer Score so the order is deterministic.
          sign * (key(a) - key(b)) || breakdownOf(b).score - breakdownOf(a).score,
    );
  }, [allFunds, sort, dir, breakdownOf]);

  const pageCount = Math.max(1, Math.ceil(sortedFunds.length / PAGE_SIZE));
  const currentPage = Math.min(page, pageCount);
  const firstIndex = (currentPage - 1) * PAGE_SIZE;
  const pageFunds = sortedFunds.slice(firstIndex, firstIndex + PAGE_SIZE);

  /** Write params (undefined/'' removes one). Replaces, so Back leaves the Explorer. */
  const update = (changes: Record<string, string | number | undefined>, resetPage = true) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (resetPage) next.delete('page');
        for (const [key, value] of Object.entries(changes)) {
          if (value === undefined || value === '') next.delete(key);
          else next.set(key, String(value));
        }
        return next;
      },
      { replace: true },
    );

  const clearFilters = () => update(Object.fromEntries(FILTER_KEYS.map((key) => [key, undefined])));

  const handleSort = (field: string) => {
    const nextDir =
      sort === field
        ? dir === 'asc' ? 'desc' : 'asc'
        : (SORT_OPTIONS.find((option) => option.field === field)?.defaultDir ?? 'desc');
    update({
      sort: field === DEFAULT_SORT ? undefined : field,
      dir: nextDir === 'desc' ? undefined : nextDir,
    });
  };

  const goToPage = (target: number) => {
    update({ page: target > 1 ? target : undefined }, false);
    resultsRef.current?.scrollIntoView({ block: 'start' });
  };

  const handleFundSelection = (fundId: string) => {
    const next = compare.includes(fundId)
      ? compare.filter((id) => id !== fundId)
      : compare.length < MAX_COMPARE
        ? [...compare, fundId]
        : compare;
    update({ compare: next.join(',') }, false);
  };

  const activeFiltersCount = FILTER_KEYS.filter((key) => params.has(key)).length;
  const showFilters = filtersOpen ?? !isMobile;
  const showCards = isMobile || view === 'cards';
  const asOf = formatDate(getLoadedDatasetGeneratedAt());

  // Looked up in the universe, not the current page: a shared URL must reproduce
  // the comparison whatever the filters are.
  const selectedFundObjects = compare
    .map((id) => universe.find((fund) => fund.id === id))
    .filter((fund): fund is MutualFund => !!fund);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-center space-y-2">
          <Search className="h-8 w-8 animate-pulse mx-auto text-primary" />
          <p className="text-muted-foreground">Searching mutual funds...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="text-center space-y-4">
        <p className="text-destructive">Error loading funds: {error.message}</p>
        <Button onClick={() => window.location.reload()}>Reload</Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5 text-primary" />
              Fund Explorer
            </CardTitle>
            {asOf && (
              <Badge variant="secondary" className="text-xs whitespace-nowrap">
                Data as of {asOf}
              </Badge>
            )}
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <div className="border-b px-4 sm:px-6 pb-4 space-y-4">
            {/* Search and Compare */}
            <div className="flex flex-col sm:flex-row gap-4">
              <div className="flex-1">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 text-gray-400 h-4 w-4" />
                  <UrlInput
                    placeholder="Search funds by name or fund house..."
                    aria-label="Search funds"
                    value={filters.searchTerm ?? ''}
                    onCommit={(value) => update({ searchTerm: value })}
                    className="pl-10 h-10 bg-background"
                  />
                </div>
              </div>
              {selectedFundObjects.length > 0 && (
                <Dialog open={showComparison} onOpenChange={setShowComparison}>
                  <DialogTrigger asChild>
                    <Button variant="default" className="whitespace-nowrap h-10 shadow-sm">
                      <GitCompare className="h-4 w-4 mr-2" />
                      Compare ({selectedFundObjects.length})
                    </Button>
                  </DialogTrigger>
                  <DialogContent
                    className="max-w-6xl max-h-[90vh] overflow-y-auto"
                    aria-describedby={undefined}
                  >
                    <DialogHeader>
                      <DialogTitle>Fund Comparison</DialogTitle>
                    </DialogHeader>
                    <FundComparison funds={selectedFundObjects} />
                  </DialogContent>
                </Dialog>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="h-8"
                aria-expanded={showFilters}
                onClick={() => setFiltersOpen(!showFilters)}
              >
                <SlidersHorizontal className="h-4 w-4 mr-2" />
                Filters
                {activeFiltersCount > 0 && (
                  <Badge variant="secondary" className="ml-2 h-5 px-1.5 text-xs">
                    {activeFiltersCount}
                  </Badge>
                )}
              </Button>
              {activeFiltersCount > 0 && (
                <Button
                  onClick={clearFilters}
                  variant="ghost"
                  size="sm"
                  className="h-8 whitespace-nowrap text-muted-foreground hover:text-foreground"
                >
                  Clear All Filters
                </Button>
              )}
              {/* Phones always get cards; the table needs the width. */}
              {!isMobile && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-8 ml-auto"
                  onClick={() => update({ view: showCards ? undefined : 'cards' }, false)}
                >
                  {showCards ? (
                    <Table2 className="h-4 w-4 mr-2" />
                  ) : (
                    <LayoutGrid className="h-4 w-4 mr-2" />
                  )}
                  {showCards ? 'Table view' : 'Card view'}
                </Button>
              )}
            </div>

            {/* Grid Filters */}
            {showFilters && (
              <div className="p-4 bg-muted/30 rounded-lg">
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
                  <div className="space-y-2">
                    <label className="text-sm font-medium">Category</label>
                    <Select
                      value={filters.category || 'all'}
                      onValueChange={(value) => update({ category: value === 'all' ? undefined : value })}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="All Categories" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Categories</SelectItem>
                        <SelectItem value="Equity">Equity</SelectItem>
                        <SelectItem value="Debt">Debt</SelectItem>
                        <SelectItem value="Hybrid">Hybrid</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2">
                    <label className="text-sm font-medium">Sub Category</label>
                    <Select
                      value={filters.subCategory || 'all'}
                      onValueChange={(value) => update({ subCategory: value === 'all' ? undefined : value })}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="All Sub Categories" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Sub Categories</SelectItem>
                        {subCategories.map(sc => (
                          <SelectItem key={sc} value={sc}>{sc}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2">
                    <label className="text-sm font-medium">Fund House</label>
                    <Select
                      value={filters.fundHouse || 'all'}
                      onValueChange={(value) => update({ fundHouse: value === 'all' ? undefined : value })}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="All Fund Houses" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Fund Houses</SelectItem>
                        {fundHouses.map(fh => (
                          <SelectItem key={fh} value={fh}>{fh}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2">
                    <label className="text-sm font-medium">Risk Level</label>
                    <Select
                      value={filters.riskLevel || 'all'}
                      onValueChange={(value) => update({ riskLevel: value === 'all' ? undefined : value })}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="All Risk Levels" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All Risk Levels</SelectItem>
                        <SelectItem value="Low">Low Risk</SelectItem>
                        <SelectItem value="Moderate">Moderate Risk</SelectItem>
                        <SelectItem value="Moderately High">Moderately High Risk</SelectItem>
                        <SelectItem value="High">High Risk</SelectItem>
                        <SelectItem value="Very High">Very High Risk</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-2">
                    <label className="text-sm font-medium">Minimum track record</label>
                    <Select
                      value={String(filters.minTrackRecordYears ?? DEFAULT_MIN_TRACK_RECORD_YEARS)}
                      onValueChange={(value) =>
                        update({
                          minTrackRecordYears:
                            Number(value) === DEFAULT_MIN_TRACK_RECORD_YEARS ? undefined : value,
                        })
                      }
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {TRACK_RECORD_PRESETS.map((preset) => (
                          <SelectItem key={preset.years} value={String(preset.years)}>
                            {preset.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  {NUMBER_FILTERS.map(({ key, label, ...inputProps }) => (
                    <div key={key} className="space-y-2">
                      <label className="text-sm font-medium" htmlFor={`filter-${key}`}>
                        {label}
                      </label>
                      <UrlInput
                        id={`filter-${key}`}
                        type="number"
                        {...inputProps}
                        value={filters[key]?.toString() ?? ''}
                        onCommit={(value) => update({ [key]: value })}
                      />
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Sort Options: the table sorts from its own headers. */}
            {showCards && (
              <div className="flex flex-wrap gap-2 items-center">
                <span className="text-sm font-medium text-muted-foreground mr-1">Sort by:</span>
                {SORT_OPTIONS.map(({ field, label }) => (
                  <Button
                    key={field}
                    variant={sort === field ? 'default' : 'ghost'}
                    size="sm"
                    onClick={() => handleSort(field)}
                    className="h-8"
                  >
                    {label}
                    {sort === field &&
                      (dir === 'desc' ? (
                        <SortDesc className="ml-1 h-3 w-3" />
                      ) : (
                        <SortAsc className="ml-1 h-3 w-3" />
                      ))}
                  </Button>
                ))}
              </div>
            )}
          </div>

          <div ref={resultsRef} className="p-4 sm:p-6 space-y-4 scroll-mt-28">
            <div className="flex items-center justify-between gap-4">
              <p className="text-sm text-muted-foreground">
                <span className="font-semibold text-foreground">
                  {sortedFunds.length.toLocaleString('en-IN')}
                </span>{' '}
                of {universe.length.toLocaleString('en-IN')} funds match
                {sortedFunds.length > 0 && (
                  <>
                    {' '}
                    · showing {firstIndex + 1}–{firstIndex + pageFunds.length}
                  </>
                )}
                {filters.minTrackRecordYears === undefined && (
                  <>
                    {' '}
                    · funds with under {DEFAULT_MIN_TRACK_RECORD_YEARS} years of history are hidden
                    by default
                  </>
                )}
                {selectedFundObjects.length > 0 && (
                  <> · {selectedFundObjects.length} selected for comparison</>
                )}
              </p>
              {compare.length > 0 && (
                <Button variant="outline" size="sm" onClick={() => update({ compare: undefined }, false)}>
                  Clear Selection
                </Button>
              )}
            </div>

            {showCards ? (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
                {pageFunds.map((fund) => (
                  <div key={fund.id} className="relative">
                    <div className="absolute top-2 right-2 z-10">
                      <Checkbox
                        aria-label={`Compare ${fund.schemeName}`}
                        checked={compare.includes(fund.id)}
                        onCheckedChange={() => handleFundSelection(fund.id)}
                        disabled={!compare.includes(fund.id) && compare.length >= MAX_COMPARE}
                        className="bg-white/90 backdrop-blur-sm"
                      />
                    </div>
                    <FundCard fund={fund} showScore={true} />
                  </div>
                ))}
              </div>
            ) : (
              pageFunds.length > 0 && (
                <FundTable
                  funds={pageFunds}
                  sort={sort}
                  dir={dir}
                  onSort={handleSort}
                  selected={compare}
                  onToggleSelected={handleFundSelection}
                  breakdownOf={breakdownOf}
                />
              )
            )}

            {pageCount > 1 && (
              <div className="flex items-center justify-center gap-3 pt-2">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={currentPage === 1}
                  onClick={() => goToPage(currentPage - 1)}
                >
                  Previous
                </Button>
                <span className="text-sm text-muted-foreground">
                  Page {currentPage} of {pageCount}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={currentPage === pageCount}
                  onClick={() => goToPage(currentPage + 1)}
                >
                  Next
                </Button>
              </div>
            )}

            {sortedFunds.length === 0 && (
              <div className="text-center py-8">
                <p className="text-muted-foreground">
                  No mutual funds match your current search criteria.
                </p>
                <Button variant="outline" onClick={clearFilters} className="mt-4">
                  Clear Filters
                </Button>
              </div>
            )}
          </div>

          {selectedFundObjects.length > 1 && (
            <div className="p-4 sm:p-6 pt-0 sm:pt-0">
              <Card>
                <CardHeader>
                  <CardTitle>Quick Comparison</CardTitle>
                </CardHeader>
                <CardContent>
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4 text-sm">
                    <div>
                      <span className="font-medium">Selected:</span>
                      <p className="text-muted-foreground">{selectedFundObjects.length} funds</p>
                    </div>
                    <div>
                      <span className="font-medium">Best 1Y Return:</span>
                      <p className="text-green-600 font-medium">
                        {formatReturn(maxOf(selectedFundObjects.map((f) => f.returns.oneYear)), 1)}
                      </p>
                    </div>
                    <div>
                      <span className="font-medium">Lowest Expense:</span>
                      <p className="text-blue-600 font-medium">
                        {formatPercent(minOf(selectedFundObjects.map((f) => f.expenseRatio)))}
                      </p>
                    </div>
                    <div>
                      <span className="font-medium">Highest Sharpe:</span>
                      <p className="text-purple-600 font-medium">
                        {formatRatio(maxOf(selectedFundObjects.map((f) => f.ratios.sharpeRatio)))}
                      </p>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

// Fund comparison component for detailed analysis
interface Leader {
  label: string;
  metricKey: string;
  className: string;
  display: string;
  house: string;
  scheme: string;
  full: string;
}

/**
 * "Best on each metric" tiles for the comparison view. Every metric here is
 * optional in the feed, so a tile can legitimately have no winner at all.
 */
function leadersFor(funds: MutualFund[]): Leader[] {
  const specs = [
    {
      label: 'Highest 1Y Return',
      metricKey: 'oneYear',
      className: 'text-green-600',
      pick: (f: MutualFund) => f.returns.oneYear,
      best: maxOf,
      display: (v: number) => formatReturn(v, 1),
    },
    {
      label: 'Lowest Expense',
      metricKey: 'expenseRatio',
      className: 'text-blue-600',
      pick: (f: MutualFund) => f.expenseRatio,
      best: minOf,
      display: (v: number) => formatPercent(v),
    },
    {
      label: 'Best Sharpe Ratio',
      metricKey: 'sharpeRatio',
      className: 'text-purple-600',
      pick: (f: MutualFund) => f.ratios.sharpeRatio,
      best: maxOf,
      display: (v: number) => formatRatio(v),
    },
    {
      label: 'Largest AUM',
      metricKey: 'aum',
      className: 'text-indigo-600',
      pick: (f: MutualFund) => f.aum,
      best: maxOf,
      display: (v: number) => formatCrore(v),
    },
  ];

  return specs.map(({ label, metricKey, className, pick, best, display }) => {
    const winning = best(funds.map(pick));
    const winner = winning == null ? undefined : funds.find((f) => pick(f) === winning);
    const named = winner ? schemeLabel(winner) : null;

    return {
      label,
      metricKey,
      className,
      display: winning == null ? 'N/A' : display(winning),
      house: named?.house ?? '',
      scheme: named?.scheme ?? '—',
      full: named?.full ?? '',
    };
  });
}

function FundComparison({ funds }: { funds: MutualFund[] }) {
  if (funds.length === 0) {
    return <div className="text-center py-8">No funds selected for comparison.</div>;
  }


  const metrics = [
    { key: 'oneYear', label: '1 Year Return', suffix: '%', color: 'text-green-600' },
    { key: 'threeYear', label: '3 Year Return', suffix: '%', color: 'text-green-600' },
    { key: 'fiveYear', label: '5 Year Return', suffix: '%', color: 'text-green-600' },
    {
      key: 'expenseRatio',
      label: 'Expense Ratio',
      suffix: '%',
      color: 'text-blue-600',
      lower: true,
    },
    { key: 'sharpeRatio', label: 'Sharpe Ratio', suffix: '', color: 'text-purple-600' },
    { key: 'sortinoRatio', label: 'Sortino Ratio', suffix: '', color: 'text-purple-600' },
    { key: 'alpha', label: 'Alpha', suffix: '', color: 'text-orange-600' },
    { key: 'beta', label: 'Beta', suffix: '', color: 'text-gray-600' },
    { key: 'aum', label: 'AUM (₹ Cr)', suffix: '', color: 'text-indigo-600' },
  ];

  return (
    <TooltipProvider>
    <div className="space-y-6">
      {/* Basic Information */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b">
              <th className="text-left p-3 font-semibold">Fund Details</th>
              {funds.map((fund) => (
                <th key={fund.id} className="text-left p-3 font-medium text-sm">
                  <div className="space-y-1">
                    <div className="font-semibold text-foreground">{fund.schemeName}</div>
                    <div className="text-xs text-muted-foreground">{fund.fundHouse}</div>
                    <Badge variant="outline" className={`text-xs ${getCategoryColor(fund.category)}`}>
                      {fund.category}
                    </Badge>
                  </div>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="border-b hover:bg-muted/50">
              <td className="p-3 font-medium flex items-center gap-2">
                <Shield className="h-4 w-4 text-muted-foreground" />
                Risk Level
              </td>
              {funds.map((fund) => (
                <td key={fund.id} className="p-3">
                  <Badge
                    variant="outline"
                    className={getRiskColor(fund.riskMetrics.risk ?? '')}
                  >
                    Risk: {fund.riskMetrics.risk ?? 'Unrated'}
                  </Badge>
                </td>
              ))}
            </tr>
            <tr className="border-b hover:bg-muted/50">
              <td className="p-3 font-medium">Sub Category</td>
              {funds.map((fund) => (
                <td key={fund.id} className="p-3 text-sm">
                  {fund.subCategory}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>

      <Separator />

      {/* Performance Metrics */}
      <div className="space-y-4">
        <h3 className="text-lg font-semibold flex items-center gap-2">
          <TrendingUp className="h-5 w-5" />
          Performance Comparison
        </h3>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse">
            <thead>
              <tr className="border-b">
                <th className="text-left p-3 font-semibold">Metrics</th>
                {funds.map((fund) => {
                  const label = schemeLabel(fund);
                  return (
                    <th
                      key={fund.id}
                      className="p-3 font-medium text-sm align-bottom min-w-[9rem] max-w-[12rem]"
                      title={label.full}
                    >
                      <div className="text-xs text-muted-foreground font-normal truncate">
                        {label.house}
                      </div>
                      <div className="leading-snug">{label.scheme}</div>
                    </th>
                  );
                })}
                <th className="text-center p-3 font-medium text-sm align-bottom">Best</th>
              </tr>
            </thead>
            <tbody>
              {metrics.map((metric) => {
                const values = funds.map((fund) => {
                  if (metric.key === 'aum') return fund.aum;
                  if (metric.key === 'expenseRatio') return fund.expenseRatio;
                  if (metric.key in fund.returns) {
                    return fund.returns[metric.key as keyof typeof fund.returns];
                  }
                  if (metric.key in fund.ratios) {
                    return fund.ratios[metric.key as keyof typeof fund.ratios];
                  }
                  return null;
                });

                const numericValues = values.filter((v): v is number => v !== null);
                // Metrics with no better direction (beta, AUM) get no winner —
                // crowning one would assert something untrue.
                const hasWinner = metricInfoFor(metric.key)?.direction !== 'depends';
                const bestValue =
                  hasWinner && numericValues.length > 0
                    ? metric.lower
                      ? Math.min(...numericValues)
                      : Math.max(...numericValues)
                    : null;

                return (
                  <tr key={metric.key} className="border-b hover:bg-muted/50">
                    <td className="p-3 font-medium">
                      <span className="inline-flex items-center gap-1.5">
                        {metric.label}
                        <DirectionHint metricKey={metric.key} />
                        <MetricInfoTip metricKey={metric.key} />
                      </span>
                    </td>
                    {funds.map((fund, index) => {
                      const value = values[index];
                      const isNumerical = typeof value === 'number';
                      const displayValue = isNumerical
                        ? metric.key === 'aum'
                          ? value.toLocaleString()
                          : value.toFixed(2)
                        : 'N/A';

                      const isBest = isNumerical && value === bestValue;

                      return (
                        <td
                          key={fund.id}
                          className={`p-3 text-center ${isBest ? 'font-bold ' + metric.color : 'text-muted-foreground'}`}
                        >
                          {displayValue}
                          {metric.suffix}
                          {isBest && <span className="ml-1">🏆</span>}
                        </td>
                      );
                    })}
                    <td className={`p-3 text-center font-bold ${metric.color}`}>
                      {typeof bestValue === 'number'
                        ? (metric.key === 'aum'
                            ? bestValue.toLocaleString()
                            : bestValue.toFixed(2)) + metric.suffix
                        : 'N/A'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      <Separator />

      {/* Key Highlights */}
      <div className="space-y-4">
        <h3 className="text-lg font-semibold flex items-center gap-2">
          <DollarSign className="h-5 w-5" />
          Key Highlights
        </h3>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {leadersFor(funds).map((leader) => (
            <Card key={leader.label}>
              <CardContent className="p-4">
                <div className="text-center">
                  <div className={`text-2xl font-bold ${leader.className}`}>{leader.display}</div>
                  <div className="text-sm text-muted-foreground inline-flex items-center gap-1.5">
                    {leader.label}
                    <MetricInfoTip metricKey={leader.metricKey} />
                  </div>
                  {/* Full name in the title, since the tile is too narrow for it. */}
                  <div className="text-xs mt-1 leading-snug" title={leader.full}>
                    <div className="font-medium">{leader.scheme}</div>
                    {leader.house && <div className="text-muted-foreground">{leader.house}</div>}
                  </div>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      </div>
    </div>
    </TooltipProvider>
  );
}
