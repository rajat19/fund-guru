/**
 * Data Fetcher Service
 * 
 * Handles fetching and batching of data from various Groww API endpoints
 */

import { batchProcessSearchData, batchProcessSchemeStats, type RedirectedFund } from '@/services/groww';
import type { GrowwScheme, GrowwSchemeStatsResponse, GrowwSearchResponse } from '@/types/api';

export interface FetchedData {
  schemeStats: Record<number, GrowwSchemeStatsResponse>;
  searchData: Record<string, GrowwSearchResponse>;
  /** Funds whose search_id redirected to a different scheme (merged/replaced). */
  redirects: RedirectedFund[];
}

export interface FetchOptions {
  statsBatchSize?: number;
  searchBatchSize?: number;
  statsDelay?: number;
  searchDelay?: number;
  /** Share of per-scheme requests allowed to fail before the fetch aborts. Defaults to 5%. */
  maxFailureRate?: number;
}

/**
 * Fetch all enhanced data (stats + search) for given schemes
 */
export const fetchEnhancedData = async (
  schemes: GrowwScheme[],
  options: FetchOptions = {},
  signal?: AbortSignal,
  onProgress?: (msg: string) => void
): Promise<FetchedData> => {
  const fetchOptions = {
    statsBatchSize: options.statsBatchSize ?? 10,
    searchBatchSize: options.searchBatchSize ?? 10,
    statsDelay: options.statsDelay ?? 500,
    searchDelay: options.searchDelay ?? 500,
  };

  console.log('📊 Fetching enhanced data for schemes...');
  
  const schemeCodes = schemes
    .map((scheme) => parseInt(String(scheme.scheme_code), 10))
    .filter((code) => !isNaN(code));
    
  const searchIds = schemes
    .map((scheme) => scheme.id)
    .filter(Boolean);

  // Build a map of search_id → scheme_name so redirected funds can be named.
  const schemeNamesBySearchId = new Map<string, string>();
  for (const s of schemes) {
    if (s.id && s.scheme_name) schemeNamesBySearchId.set(s.id, s.scheme_name);
  }

  console.log(`🔢 Processing ${schemeCodes.length} scheme codes and ${searchIds.length} search IDs`);

  if (signal?.aborted) throw new Error('Sync cancelled by user');

  // Fetch both types of data in parallel. Errors propagate: a batch run that
  // throws has either been cancelled or blown its failure budget, and carrying on
  // with empty data would publish a dataset with every fund quietly missing.
  const [schemeStats, searchResult] = await Promise.all([
    batchProcessSchemeStats(
      schemeCodes,
      fetchOptions.statsBatchSize,
      fetchOptions.statsDelay,
      onProgress,
      signal,
      options.maxFailureRate,
    ),
    batchProcessSearchData(
      searchIds,
      fetchOptions.searchBatchSize,
      fetchOptions.searchDelay,
      onProgress,
      signal,
      schemeNamesBySearchId,
      options.maxFailureRate,
    ),
  ]);

  console.log(`✅ Fetched stats for ${Object.keys(schemeStats).length} schemes`);
  console.log(`✅ Fetched search data for ${Object.keys(searchResult.data).length} schemes`);

  return { schemeStats, searchData: searchResult.data, redirects: searchResult.redirects };
};
