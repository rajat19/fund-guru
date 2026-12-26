import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertFailureBudget,
  GrowwRequestError,
  growwFetchJson,
} from '@/services/groww/request';

const URL = 'https://groww.test/thing';
const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const status = (code: number) => new Response('upstream said no', { status: code });

describe('growwFetchJson', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns the parsed body without retrying on success', async () => {
    fetchMock.mockResolvedValueOnce(ok({ total_results: 3 }));

    await expect(growwFetchJson(URL, { baseDelayMs: 0 })).resolves.toEqual({ total_results: 3 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([500, 503, 429])('retries HTTP %i', async (code) => {
    fetchMock.mockResolvedValueOnce(status(code)).mockResolvedValueOnce(ok({ fine: true }));

    await expect(growwFetchJson(URL, { baseDelayMs: 0 })).resolves.toEqual({ fine: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries a network error', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(ok({ fine: true }));

    await expect(growwFetchJson(URL, { baseDelayMs: 0 })).resolves.toEqual({ fine: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries a 200 whose body is not JSON', async () => {
    // A block page served with a 200 must not be mistaken for data.
    fetchMock
      .mockResolvedValueOnce(new Response('<html>Access denied</html>', { status: 200 }))
      .mockResolvedValueOnce(ok({ fine: true }));

    await expect(growwFetchJson(URL, { baseDelayMs: 0 })).resolves.toEqual({ fine: true });
  });

  it.each([400, 403, 404])('does not retry HTTP %i', async (code) => {
    fetchMock.mockResolvedValue(status(code));

    const error = await growwFetchJson(URL, { baseDelayMs: 0 }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GrowwRequestError);
    expect((error as GrowwRequestError).status).toBe(code);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('fails on a 3xx unless the endpoint uses it as an answer', async () => {
    const moved = () =>
      new Response(JSON.stringify({ search_id: 'new-name', scheme_name: null }), { status: 308 });

    fetchMock.mockResolvedValueOnce(moved());
    await expect(growwFetchJson(URL, { baseDelayMs: 0 })).rejects.toMatchObject({ status: 308 });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fetchMock.mockResolvedValueOnce(moved());
    await expect(
      growwFetchJson(URL, { baseDelayMs: 0, redirectIsData: true }),
    ).resolves.toEqual({ search_id: 'new-name', scheme_name: null });
  });

  it('still retries a 5xx when redirects count as data', async () => {
    fetchMock.mockResolvedValueOnce(status(502)).mockResolvedValueOnce(ok({ fine: true }));

    await expect(
      growwFetchJson(URL, { baseDelayMs: 0, redirectIsData: true }),
    ).resolves.toEqual({ fine: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('gives up after the configured retries and reports the last status', async () => {
    fetchMock.mockImplementation(async () => status(503));

    const error = await growwFetchJson(URL, { retries: 2, baseDelayMs: 0 }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(GrowwRequestError);
    expect((error as GrowwRequestError).status).toBe(503);
    expect((error as GrowwRequestError).message).toContain('3 attempt(s)');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('doubles the wait between attempts', async () => {
    fetchMock.mockImplementation(async () => status(503));
    const timeouts = vi.spyOn(globalThis, 'setTimeout');

    await growwFetchJson(URL, { retries: 3, baseDelayMs: 5 }).catch(() => {});
    expect(timeouts.mock.calls.map(([, ms]) => ms)).toEqual([5, 10, 20]);
  });
});

describe('assertFailureBudget', () => {
  it('allows failures up to the limit', () => {
    expect(() => assertFailureBudget('Stats', 0, 100, 0.05)).not.toThrow();
    expect(() => assertFailureBudget('Stats', 5, 100, 0.05)).not.toThrow();
  });

  it('throws once failures exceed the limit', () => {
    expect(() => assertFailureBudget('Stats', 6, 100, 0.05)).toThrow(/6 of 100 requests failed/);
  });

  it('judges against the whole run, so it can abort before the run ends', () => {
    // 80 failures in the first few batches of a 1,553-scheme run is already over 5%.
    expect(() => assertFailureBudget('Search data', 80, 1553, 0.05)).toThrow();
    expect(() => assertFailureBudget('Search data', 77, 1553, 0.05)).not.toThrow();
  });
});
