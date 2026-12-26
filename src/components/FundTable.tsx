import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowDown, ArrowUp } from 'lucide-react';
import { MutualFund } from '@/types/mutualFund';
import type { ScoreBreakdown } from '@/utils/scoringEngine';
import { METRIC_COLUMNS, SORT_OPTIONS, MAX_COMPARE, type SortDirection } from '@/utils/explorerParams';
import { getReturnColor } from '@/utils/format';
import { cn } from '@/lib/utils';
import { Checkbox } from '@/components/ui/checkbox';
import { MetricInfoTip } from '@/components/MetricInfoTip';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

interface FundTableProps {
  funds: MutualFund[];
  sort: string;
  dir: SortDirection;
  onSort: (field: string) => void;
  selected: string[];
  onToggleSelected: (fundId: string) => void;
  breakdownOf: (fund: MutualFund) => ScoreBreakdown;
}

const CELL = 'px-2 py-1.5';
const NUMERIC = `${CELL} text-right tabular-nums whitespace-nowrap`;

/** Dense, sortable view of one page of the screen. Requires a TooltipProvider above it. */
export function FundTable({
  funds,
  sort,
  dir,
  onSort,
  selected,
  onToggleSelected,
  breakdownOf,
}: FundTableProps) {
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className="h-9 w-8 px-2">
            <span className="sr-only">Compare</span>
          </TableHead>
          {SORT_OPTIONS.map(({ field, label, metricKey }) => {
            const active = sort === field;
            const SortIcon = dir === 'asc' ? ArrowUp : ArrowDown;
            return (
              <TableHead
                key={field}
                aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                className={cn('h-9 px-2 whitespace-nowrap', field !== 'fundName' && 'text-right')}
              >
                <span className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onSort(field)}
                    className={cn(
                      'inline-flex items-center gap-1 font-medium hover:text-foreground transition-colors',
                      active && 'text-foreground',
                    )}
                  >
                    {label}
                    {active && <SortIcon className="h-3 w-3" aria-hidden />}
                  </button>
                  {metricKey && <MetricInfoTip metricKey={metricKey} />}
                </span>
              </TableHead>
            );
          })}
        </TableRow>
      </TableHeader>
      <TableBody>
        {funds.map((fund) => {
          const isSelected = selected.includes(fund.id);
          const breakdown = breakdownOf(fund);
          return (
            <TableRow key={fund.id} data-state={isSelected ? 'selected' : undefined}>
              <TableCell className={CELL}>
                <Checkbox
                  aria-label={`Compare ${fund.schemeName}`}
                  checked={isSelected}
                  onCheckedChange={() => onToggleSelected(fund.id)}
                  disabled={!isSelected && selected.length >= MAX_COMPARE}
                />
              </TableCell>
              {/* w-full + max-w-0: the name column takes the slack and truncates,
                  so the numeric columns keep their width on narrow screens. */}
              <TableCell className={cn(CELL, 'w-full min-w-[13rem] max-w-0')}>
                <Link
                  to={`/fund/${fund.id}`}
                  className="block truncate font-medium hover:text-primary hover:underline"
                  title={fund.schemeName}
                >
                  {fund.schemeName}
                </Link>
                <div className="truncate text-xs text-muted-foreground">
                  {[fund.fundHouse, fund.subCategory].filter(Boolean).join(' · ')}
                </div>
              </TableCell>
              <TableCell
                className={cn(
                  NUMERIC,
                  'font-semibold',
                  breakdown.hasSufficientData ? 'text-primary' : 'text-muted-foreground',
                )}
                title={
                  breakdown.hasSufficientData
                    ? undefined
                    : `Limited data — ${Math.round(breakdown.coverage * 100)}% of metrics available`
                }
              >
                {!breakdown.hasSufficientData && (
                  <AlertTriangle
                    className="mr-1 inline h-3 w-3 text-amber-600 dark:text-amber-400"
                    aria-label="Limited data"
                  />
                )}
                {breakdown.score.toFixed(1)}
              </TableCell>
              {METRIC_COLUMNS.map((column) => {
                const value = column.value(fund);
                return (
                  <TableCell
                    key={column.field}
                    className={cn(NUMERIC, column.isReturn && getReturnColor(value))}
                  >
                    {column.format(value)}
                  </TableCell>
                );
              })}
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}
