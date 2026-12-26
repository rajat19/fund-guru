import { GrowwScheme, GrowwSchemeResponse } from '@/types/api';
import { DERIVED_SCHEME_URL, delay } from '@/services/groww/constant';
import { growwFetchJson } from '@/services/groww/request';

export const getDerivedScheme = async (page: number = 0): Promise<GrowwSchemeResponse> => {
  const params = new URLSearchParams({
    doc_type: 'scheme',
    page: page.toString(),
    plan_type: 'Direct',
    sort_by: '0',
    size: '20',
  });

  return growwFetchJson<GrowwSchemeResponse>(`${DERIVED_SCHEME_URL}?${params}`);
};

export const getAllDerivedSchemes = async (
  maxSchemesToFetch?: number,
  onProgress?: (msg: string) => void,
  signal?: AbortSignal
): Promise<GrowwScheme[]> => {
  console.log('🚀 Starting to fetch all mutual fund derived schemes...');

  const initialResponse = await getDerivedScheme(0);
  let totalSchemes = initialResponse.total_results || 0;
  const perPage = initialResponse.content?.length || 20;

  if (maxSchemesToFetch) {
    totalSchemes = maxSchemesToFetch;
  }

  console.log(`📊 Total derived schemes: ${totalSchemes}, Per page: ${perPage}`);

  const allFunds: GrowwScheme[] = [...(initialResponse.content || [])];
  const totalPages = Math.ceil(totalSchemes / perPage);

  for (let page = 1; page < totalPages; page++) {
    if (signal?.aborted) {
      console.log('⚠️ Fetching derived schemes cancelled by user.');
      throw new Error('Sync cancelled by user');
    }

    const msg = `Fetching derived page ${page + 1}/${totalPages}`;
    console.log(`📄 ${msg}...`);
    if (onProgress) onProgress(msg);

    // No catch: a page that still fails after retries is twenty funds missing
    // from the universe, so it fails the sync rather than being skipped.
    const schemes = await getDerivedScheme(page);
    if (schemes.content) {
      allFunds.push(...schemes.content);
    }

    // Add delay to avoid rate limiting
    await delay(1000);
  }

  console.log(`✅ Successfully fetched ${allFunds.length} derived schemes`);
  return allFunds;
};
