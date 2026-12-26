import { GrowwSchemeStatsResponse } from '@/types/api';
import { delay, SCHEME_STATS_URL } from '@/services/groww/constant';
import {
  assertFailureBudget,
  DEFAULT_MAX_FAILURE_RATE,
  growwFetchJson,
} from '@/services/groww/request';

export const getSchemeStats = async (
  schemeCode: number | string,
): Promise<GrowwSchemeStatsResponse> => {
  const url = SCHEME_STATS_URL.replace('{scheme_code}', schemeCode.toString());

  const data = await growwFetchJson<GrowwSchemeStatsResponse>(url);
  return {
    ...data,
    scheme_code: typeof schemeCode === 'string' ? parseInt(schemeCode, 10) : schemeCode,
  };
};

export const batchProcessSchemeStats = async (
  schemeCodes: (number | string)[],
  batchSize: number = 10,
  delayMs: number = 500,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal,
  maxFailureRate: number = DEFAULT_MAX_FAILURE_RATE,
): Promise<Record<string, GrowwSchemeStatsResponse>> => {
  if (schemeCodes.length === 0) {
    return {};
  }

  console.log(`🔄 Processing ${schemeCodes.length} scheme stats in batches of ${batchSize}...`);

  const results: Record<string, GrowwSchemeStatsResponse> = {};
  let failed = 0;
  const totalBatches = Math.ceil(schemeCodes.length / batchSize);

  for (let i = 0; i < schemeCodes.length; i += batchSize) {
    if (signal?.aborted) {
      console.log('⚠️ Batch processing scheme stats cancelled by user.');
      throw new Error('Sync cancelled by user');
    }

    const currentBatchNum = Math.floor(i / batchSize) + 1;
    const msg = `Fetching stats batch ${currentBatchNum}/${totalBatches}`;
    console.log(`📊 ${msg}...`);
    if (onProgress) onProgress(msg);

    const batch = schemeCodes.slice(i, i + batchSize);

    const batchPromises = batch.map(async (schemeCode) => {
      try {
        return await getSchemeStats(schemeCode);
      } catch (error) {
        console.error(`❌ Error fetching stats for scheme ${schemeCode}:`, error);
        failed++;
        return null;
      }
    });

    const batchResults = await Promise.all(batchPromises);
    batchResults.forEach((result) => {
      if (result) {
        results[result.scheme_code] = result;
      }
    });
    assertFailureBudget('Scheme stats', failed, schemeCodes.length, maxFailureRate);

    // Add delay between batches
    if (i + batchSize < schemeCodes.length) {
      await delay(delayMs);
    }
  }

  console.log(`✅ Successfully processed ${Object.keys(results).length} scheme stats (${failed} failed)`);
  return results;
};
