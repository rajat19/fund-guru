import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { updateLocalCache, writeHoldings } from '@/services/dataExporter';
import type { MutualFund } from '@/types/mutualFund';

const makeFunds = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ id: `fund-${i}` })) as unknown as MutualFund[];

describe('updateLocalCache (Node)', () => {
  let outDir: string;
  const fundsFile = () => path.join(outDir, 'data', 'funds.json');
  const readCount = async () => JSON.parse(await fs.readFile(fundsFile(), 'utf-8')).count;

  beforeEach(async () => {
    outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fund-guru-export-'));
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(outDir, { recursive: true, force: true });
  });

  it('writes the dataset envelope under the given directory', async () => {
    await updateLocalCache(makeFunds(3), { outDir });

    const written = JSON.parse(await fs.readFile(fundsFile(), 'utf-8'));
    expect(written.count).toBe(3);
    expect(written.funds).toHaveLength(3);
    expect(typeof written.generatedAt).toBe('string');
  });

  it('refuses a sharp fund-count drop and leaves the existing file alone', async () => {
    await updateLocalCache(makeFunds(100), { outDir });

    await expect(updateLocalCache(makeFunds(50), { outDir, maxCountDrop: 0.1 })).rejects.toThrow(
      /Fund count fell from 100 to 50/,
    );
    expect(await readCount()).toBe(100);
  });

  it('writes when the drop is within the limit', async () => {
    await updateLocalCache(makeFunds(100), { outDir });
    await updateLocalCache(makeFunds(95), { outDir, maxCountDrop: 0.1 });

    expect(await readCount()).toBe(95);
  });

  it('writes when there is no previous file to compare with', async () => {
    await updateLocalCache(makeFunds(10), { outDir, maxCountDrop: 0.1 });

    expect(await readCount()).toBe(10);
  });

  it('refuses to write an empty dataset', async () => {
    await updateLocalCache(makeFunds(100), { outDir });

    await expect(updateLocalCache([], { outDir })).rejects.toThrow(/no funds/);
    expect(await readCount()).toBe(100);
  });

  it('writes holdings under the same directory', async () => {
    await writeHoldings({ '1': { schemeCode: 1, portfolioDate: null, holdings: [] } }, outDir);

    const written = JSON.parse(await fs.readFile(path.join(outDir, 'data', 'holdings.json'), 'utf-8'));
    expect(written.count).toBe(1);
  });
});
