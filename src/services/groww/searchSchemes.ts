import { GrowwSearchResponse } from '@/types/api';
import { delay, MF_SEARCH_API } from '@/services/groww/constant';
import {
  assertFailureBudget,
  DEFAULT_MAX_FAILURE_RATE,
  growwFetchJson,
} from '@/services/groww/request';

/** A fund whose search_id redirected to a different scheme during the fetch. */
export interface RedirectedFund {
  /** The original search_id we requested. */
  oldId: string;
  /** The scheme_name from the original scheme listing (may differ from what the API returns). */
  oldSchemeName: string;
  /** Where Groww redirected us — the replacement fund's search_id. */
  newSearchId: string;
  /** The replacement fund's scheme_name from the redirect response. */
  newSchemeName: string | null;
}

export interface SearchDataResult {
  data: Record<string, GrowwSearchResponse>;
  redirects: RedirectedFund[];
}

/**
 * A renamed or merged fund comes back as a 308 whose body carries the new
 * `search_id` and nulls elsewhere. That is an answer, read below as a redirect —
 * unlike a 5xx, which used to be parsed the same way and misreported as one.
 */
export const getSchemeSearchData = (searchId: string): Promise<GrowwSearchResponse> =>
  growwFetchJson<GrowwSearchResponse>(MF_SEARCH_API.replace('{search_id}', searchId), {
    redirectIsData: true,
  });

export const batchProcessSearchData = async (
  searchIds: string[],
  batchSize: number = 10,
  delayMs: number = 500,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal,
  /** Map of search_id → scheme_name from the original listing, so we can name redirected funds. */
  schemeNamesBySearchId?: Map<string, string>,
  maxFailureRate: number = DEFAULT_MAX_FAILURE_RATE,
): Promise<SearchDataResult> => {
  if (searchIds.length === 0) {
    return { data: {}, redirects: [] };
  }

  console.log(`🔍 Processing ${searchIds.length} search data in batches of ${batchSize}...`);

  const results: Record<string, GrowwSearchResponse> = {};
  const redirects: RedirectedFund[] = [];
  let failed = 0;
  const totalBatches = Math.ceil(searchIds.length / batchSize);

  for (let i = 0; i < searchIds.length; i += batchSize) {
    if (signal?.aborted) {
      console.log('⚠️ Batch processing search data cancelled by user.');
      throw new Error('Sync cancelled by user');
    }

    const currentBatchNum = Math.floor(i / batchSize) + 1;
    const msg = `Fetching search batch ${currentBatchNum}/${totalBatches}`;
    console.log(`📊 ${msg}...`);
    if (onProgress) onProgress(msg);

    const batch = searchIds.slice(i, i + batchSize);

    const batchPromises = batch.map(async (searchId) => {
      try {
        const result = await getSchemeSearchData(searchId);
        
        // Detect if the fund was replaced or is invalid
        if (result.search_id !== searchId || !result.scheme_name) {
          const oldName = schemeNamesBySearchId?.get(searchId) ?? searchId;
          console.warn(`⚠️ Fund replaced or invalid: ${oldName} (redirects to ${result.search_id || 'unknown'}). Skipping.`);
          redirects.push({
            oldId: searchId,
            oldSchemeName: oldName,
            newSearchId: result.search_id ?? '',
            newSchemeName: result.scheme_name ?? null,
          });
          return null;
        }
        
        return { originalId: searchId, data: result };
      } catch (error) {
        console.error(`❌ Error fetching search data for ${searchId}:`, error);
        failed++;
        return null;
      }
    });

    const batchResults = await Promise.all(batchPromises);
    batchResults.forEach((item) => {
      if (item) {
        results[item.originalId] = item.data;
      }
    });
    // Redirects are a real answer from Groww, not a failure, so they are not counted.
    assertFailureBudget('Search data', failed, searchIds.length, maxFailureRate);

    // Add delay between batches
    if (i + batchSize < searchIds.length) {
      await delay(delayMs);
    }
  }

  console.log(`✅ Successfully processed ${Object.keys(results).length} search data (${failed} failed)`);
  if (redirects.length > 0) {
    console.log(`🔀 Detected ${redirects.length} redirected/replaced fund(s)`);
  }
  return { data: results, redirects };
};
