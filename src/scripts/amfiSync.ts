/**
 * AMFI sync: benchmark returns, filed expense ratio and ISIN for every fund in
 * funds.json. Writes public/data/amfi.json.
 *
 *   pnpm sync:amfi
 *
 * Independent of `pnpm sync:data`: it only reads funds.json for the scheme
 * codes, makes about 57 requests and takes about a minute.
 */

import fs from 'fs/promises';
import path from 'path';
import {
  amfiDateToIso,
  buildAmfiDataset,
  fetchFundPerformance,
  fetchNavReport,
  fetchTer,
  type TerEntry,
} from '@/services/amfi';
import { DATASET_PATH, isFundDataset } from '@/types/dataset';
import { AMFI_PATH } from '@/types/enrichment';

/** Below this the name join has broken, not merely drifted. Measured: 95.8%. */
const MIN_JOIN_RATE = 0.8;
/** Measured 0.2%. A jump means names now point at the wrong schemes. */
const MAX_NAV_MISMATCH_RATE = 0.05;

const main = async () => {
  const datasetFile = path.resolve(process.cwd(), 'public', DATASET_PATH);
  const parsed: unknown = JSON.parse(await fs.readFile(datasetFile, 'utf8'));
  if (!isFundDataset(parsed)) throw new Error(`${datasetFile} is not a fund dataset`);
  const schemeCodes = parsed.funds.map((fund) => fund.schemeCode);

  console.log('📈 Fetching AMFI fund performance…');
  const { reportDate, rows } = await fetchFundPerformance();
  console.log(`   ${rows.length} schemes as of ${reportDate}`);

  console.log('🧾 Fetching AMFI NAV report…');
  const navRows = await fetchNavReport(reportDate);
  console.log(`   ${navRows.length} NAVs`);

  // Enrichment within enrichment: a TER failure costs one field, not the run.
  let ter = new Map<string, TerEntry>();
  const iso = amfiDateToIso(reportDate) ?? new Date().toISOString();
  try {
    console.log('💸 Fetching AMFI expense ratios (slow)…');
    ter = await fetchTer(`${iso.slice(5, 7)}-${iso.slice(0, 4)}`);
    console.log(`   ${ter.size} schemes`);
  } catch (error) {
    console.warn('⚠️ TER fetch failed; continuing without expense ratios:', error);
  }

  const { dataset, stats } = buildAmfiDataset({ schemeCodes, navRows, reportDate, performance: rows, ter });
  console.log('🔗 Join:', stats);

  if (stats.withPerformance < stats.funds * MIN_JOIN_RATE) {
    throw new Error('Too few funds joined to AMFI performance rows; not writing.');
  }
  if (stats.navMismatches > stats.withPerformance * MAX_NAV_MISMATCH_RATE) {
    throw new Error('AMFI NAVs disagree with the joined performance rows; not writing.');
  }

  const target = path.resolve(process.cwd(), 'public', AMFI_PATH);
  await fs.writeFile(target, JSON.stringify(dataset));
  const { size } = await fs.stat(target);
  console.log(`✅ Wrote ${AMFI_PATH}: ${dataset.count} funds, ${(size / 1024 / 1024).toFixed(2)} MB`);
};

main().catch((error) => {
  console.error('❌ AMFI sync failed:', error);
  process.exit(1);
});
