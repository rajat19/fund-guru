import { DEFAULT_HEADERS, delay } from '@/services/groww/constant';

export interface GrowwRequestOptions {
  /** Extra attempts after the first. */
  retries?: number;
  /** Wait before the first retry; doubles on each one after (1s, 2s, 4s). */
  baseDelayMs?: number;
  /**
   * Parse a 3xx body as the answer instead of failing.
   *
   * The scheme search endpoint reports a renamed or merged fund as a 308 with no
   * Location header and a JSON body naming the replacement `search_id`. `fetch`
   * follows real redirects itself, so a 3xx that reaches us is that payload.
   */
  redirectIsData?: boolean;
}

/**
 * Share of per-scheme requests allowed to fail before the sync aborts. A healthy
 * run loses about 1% (the committed dataset has stats for 99% of funds), so 5%
 * means something is wrong upstream rather than a few odd schemes.
 */
export const DEFAULT_MAX_FAILURE_RATE = 0.05;

/** A Groww request that failed for good — not retryable, or retries exhausted. */
export class GrowwRequestError extends Error {
  constructor(
    message: string,
    /** HTTP status, or undefined when the request never got a response. */
    readonly status?: number,
  ) {
    super(message);
    this.name = 'GrowwRequestError';
  }
}

/**
 * The one place a Groww request is made.
 *
 * Retries what is worth retrying — 5xx, 429 and failures with no usable response
 * (network errors, a body that is not JSON) — and throws on everything else, so
 * a caller never parses an error body as if it were data. The one exception is
 * opt-in: see `redirectIsData`.
 */
export const growwFetchJson = async <T>(
  url: string,
  { retries = 3, baseDelayMs = 1000, redirectIsData = false }: GrowwRequestOptions = {},
): Promise<T> => {
  for (let attempt = 0; ; attempt++) {
    let status: number | undefined;
    let reason: string;

    try {
      const response = await fetch(url, { headers: DEFAULT_HEADERS });
      const isData =
        response.ok || (redirectIsData && response.status >= 300 && response.status < 400);
      // Parsed inside the try on purpose: a body that is not JSON (a block page
      // served as 200) lands in the catch with no status, and is retried.
      if (isData) return (await response.json()) as T;
      status = response.status;
      reason = `HTTP ${status} ${response.statusText}`.trim();
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }

    const retryable = status === undefined || status >= 500 || status === 429;
    if (!retryable || attempt >= retries) {
      throw new GrowwRequestError(
        `${url} failed after ${attempt + 1} attempt(s): ${reason}`,
        status,
      );
    }

    const waitMs = baseDelayMs * 2 ** attempt;
    console.warn(`↻ ${reason} from ${url} — retry ${attempt + 1}/${retries} in ${waitMs}ms`);
    await delay(waitMs);
  }
};

/**
 * Abort a batch run once more requests have failed than the budget allows.
 *
 * Called after every batch rather than once at the end: when Groww starts
 * refusing us there is no point spending another fifteen minutes retrying into
 * it, and the final rate could not come back under the limit anyway.
 */
export const assertFailureBudget = (
  label: string,
  failed: number,
  total: number,
  maxFailureRate: number,
): void => {
  if (failed > total * maxFailureRate) {
    throw new Error(
      `${label}: ${failed} of ${total} requests failed, over the ${(maxFailureRate * 100).toFixed(0)}% limit ` +
        '(--max-failure-rate). Aborting; nothing was written.',
    );
  }
};
