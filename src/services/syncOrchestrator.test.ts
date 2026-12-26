import { beforeEach, describe, expect, it, vi } from 'vitest';

// Everything that touches the network, the filesystem or Firebase is replaced,
// so what is left is the orchestrator's own decision: where a run may write.
vi.mock('@/services/groww', () => ({ getAllSchemes: vi.fn(async () => []) }));
vi.mock('@/services/dataFetcher', () => ({
  fetchEnhancedData: vi.fn(async () => ({ schemeStats: {}, searchData: {}, redirects: [] })),
}));
vi.mock('@/services/inceptionDates', () => ({
  fetchInceptionDates: vi.fn(async () => new Map()),
  applyInceptionDates: (funds: unknown[]) => ({ funds, matched: 0 }),
}));
vi.mock('@/services/firebaseService', () => ({ saveFundsInBatches: vi.fn() }));
vi.mock('@/services/dataExporter', () => ({
  GENERATED_DIR: '__generated__',
  updateLocalCache: vi.fn(),
  writeHoldings: vi.fn(),
  exportToCSV: vi.fn(),
  exportToJSON: vi.fn(),
}));

import { updateLocalCache, writeHoldings } from '@/services/dataExporter';
import { fetchEnhancedData } from '@/services/dataFetcher';
import { executeSync } from '@/services/syncOrchestrator';

describe('executeSync output target', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it.each([{ maxSchemesToFetch: 100 }, { limit: 100 }])(
    'sends a partial run (%o) to __generated__, never public/data',
    async (partial) => {
      await executeSync({ ...partial, skipFirebase: true });

      expect(updateLocalCache).toHaveBeenCalledWith([], { outDir: '__generated__' });
      expect(writeHoldings).toHaveBeenCalledWith({}, '__generated__');
    },
  );

  it('publishes a full run, guarded against a fund-count drop', async () => {
    await executeSync({ skipFirebase: true });

    expect(updateLocalCache).toHaveBeenCalledWith([], { maxCountDrop: 0.1 });
    expect(writeHoldings).toHaveBeenCalledWith({});
  });

  it('passes the guard thresholds through', async () => {
    await executeSync({ skipFirebase: true, maxCountDrop: 0.3, maxFailureRate: 0.2 });

    expect(updateLocalCache).toHaveBeenCalledWith([], { maxCountDrop: 0.3 });
    expect(vi.mocked(fetchEnhancedData).mock.calls[0][1]).toMatchObject({ maxFailureRate: 0.2 });
  });

  it('does not write anything when the fetch fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(fetchEnhancedData).mockRejectedValueOnce(new Error('Search data: 90 of 1553 requests failed'));

    await expect(executeSync({ skipFirebase: true })).rejects.toThrow(/requests failed/);
    expect(updateLocalCache).not.toHaveBeenCalled();
    expect(writeHoldings).not.toHaveBeenCalled();
  });
});
