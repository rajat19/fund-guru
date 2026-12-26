import { spawnSync } from 'child_process';
import { describe, expect, it } from 'vitest';

// Runs the real script against the committed dataset. `--max-age-days 0` makes
// any dataset stale, so the result does not depend on when the test runs.
const verify = (...flags: string[]) =>
  spawnSync(
    process.execPath,
    ['--import', 'tsx', 'src/scripts/verifyDataset.ts', '--max-age-days', '0', ...flags],
    { encoding: 'utf-8' },
  );

describe('verify:dataset age limit', () => {
  it('fails on a stale dataset by default', () => {
    const result = verify();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('limit 0');
  });

  it('only warns with --age-warn-only', () => {
    const result = verify('--age-warn-only');
    expect(result.stdout).toContain('::warning title=Stale dataset::');
    expect(result.status).toBe(0);
  });
});
