/**
 * AMFI enrichment
 * ===============
 *
 * AMFI (the industry body every AMC reports to) publishes three things Groww
 * does not: benchmark returns per scheme, the filed expense ratio, and the ISIN.
 * This module fetches them and joins them to the fund universe.
 *
 * The join is the awkward part. NAV files carry the AMFI scheme code, which is
 * what funds.json is keyed on. The performance and TER feeds carry only a
 * scheme-level name ("Axis Midcap Fund", no plan or option). The NAV file has
 * both, so it is the bridge:
 *
 *   schemeCode → NAV row → scheme name → performance row / TER row
 *
 * Measured on 1,553 funds: 95.8% join to a performance row, and the direct NAV
 * in that row equals the NAV file's value for 99.8% of them, which is what the
 * mismatch tripwire in `buildAmfiDataset` leans on.
 *
 * None of these endpoints is documented. Columns are resolved from header names
 * and a missing one throws, so a format change fails the sync loudly instead of
 * writing shifted data.
 */

import { squashName } from '@/utils/fundMatch';
import { toNumber, type NumericLike } from '@/utils/number';
import { excelSerialToIso, readXlsx } from '@/utils/xlsx';
import type { AmfiDataset, AmfiFund, HorizonReturns } from '@/types/enrichment';

const SITE = 'https://www.amfiindia.com';
const PORTAL = 'https://portal.amfiindia.com';

/** The performance gateway answers 403 to Node's default user agent. */
const HEADERS = { 'user-agent': 'Mozilla/5.0 (compatible; fund-data-sync)' };

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** One retry: the gateway drops an idle keep-alive socket now and then. */
const request = async (url: string, init: RequestInit = {}): Promise<Response> => {
  const attempt = async () => {
    const response = await fetch(url, { ...init, headers: { ...HEADERS, ...init.headers } });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return response;
  };
  return attempt().catch(async () => {
    await delay(3000);
    return attempt();
  });
};

/** Collapses every rendering of a scheme name to one key. */
export const nameKey = (name: string): string =>
  squashName(
    name
      // The TER workbook double-encodes ampersands, so "&amp;" survives XML decoding.
      .replace(/&amp;/g, '&')
      .replace(/&/g, ' and ')
      // "(Formerly Known as …)" and "(MOFNIFTY500)" appear in one feed and not another.
      .replace(/\s*\([^)]*\)\s*$/, ''),
  );

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** `23-Dec-2026` → `2026-12-23`, or null. */
export const amfiDateToIso = (value: string): string | null => {
  const match = /^(\d{2})-([A-Za-z]{3})-(\d{4})$/.exec(value.trim());
  const month = match ? MONTHS.indexOf(match[2].toLowerCase()) : -1;
  return match && month >= 0
    ? `${match[3]}-${String(month + 1).padStart(2, '0')}-${match[1]}`
    : null;
};

/* ---------------------------------------------------------------------------
 * NAV report
 * ------------------------------------------------------------------------- */

export interface NavRow {
  schemeCode: number;
  /** Scheme-level name, without plan or option. */
  schemeName: string;
  plan: string;
  option: string;
  isin: string | null;
  nav: number;
  /** ISO. */
  date: string;
}

const headerKey = (cell: string) => cell.toLowerCase().replace(/[^a-z]/g, '');

/**
 * Parse an AMFI NAV file: `NAVAll.txt` or the dated history report.
 *
 * The two put the same columns in a different order, and NAVAll gained the Plan
 * and Option columns in 2026, so positions come from the header row.
 */
export const parseNavReport = (text: string): NavRow[] => {
  const lines = text.split(/\r?\n/);
  const header = (lines[0] ?? '').split(';').map(headerKey);

  const column = (name: string): number => {
    const index = header.indexOf(name);
    if (index === -1) {
      throw new Error(`AMFI NAV report is missing "${name}". Found: ${header.join(', ')}`);
    }
    return index;
  };
  const code = column('schemecode');
  const name = column('schemename');
  const plan = column('plan');
  const option = column('option');
  const isin = column('isindivpayoutisingrowth');
  const nav = column('netassetvalue');
  const date = column('date');

  const rows: NavRow[] = [];
  for (const line of lines.slice(1)) {
    const cells = line.split(';');
    if (cells.length < header.length) continue; // blank, AMC and category lines

    const schemeCode = Number.parseInt(cells[code], 10);
    const value = toNumber(cells[nav]);
    const iso = amfiDateToIso(cells[date]);
    if (!Number.isFinite(schemeCode) || value == null || value <= 0 || !iso) continue;

    rows.push({
      schemeCode,
      schemeName: cells[name].trim(),
      plan: cells[plan].trim(),
      option: cells[option].trim(),
      isin: /^INF[A-Z0-9]{9}$/.test(cells[isin].trim()) ? cells[isin].trim() : null,
      nav: value,
      date: iso,
    });
  }
  return rows;
};

/** Every scheme's NAV on one day (`23-Dec-2026`). About 1 MB. */
export const fetchNavReport = async (amfiDate: string): Promise<NavRow[]> => {
  const url = `${PORTAL}/DownloadNAVHistoryReport_Po.aspx?frmdt=${amfiDate}&todt=${amfiDate}`;
  return parseNavReport(await (await request(url)).text());
};

/* ---------------------------------------------------------------------------
 * Fund performance
 * ------------------------------------------------------------------------- */

export interface PerformanceRow {
  schemeName: string;
  subCategory: string;
  benchmark: string | null;
  navDate: string | null;
  navDirect: NumericLike;
  dailyAUM: NumericLike;
  return1YearDirect: NumericLike;
  return3YearDirect: NumericLike;
  return5YearDirect: NumericLike;
  return10YearDirect: NumericLike;
  /** ETFs have no plans; their returns are filed under Regular. */
  return1YearRegular: NumericLike;
  return3YearRegular: NumericLike;
  return5YearRegular: NumericLike;
  return10YearRegular: NumericLike;
  return1YearBenchmark: NumericLike;
  return3YearBenchmark: NumericLike;
  return5YearBenchmark: NumericLike;
  return10YearBenchmark: NumericLike;
  ir1YrDirect: NumericLike;
  ir3YrDirect: NumericLike;
  ir5YrDirect: NumericLike;
  ir10YrDirect: NumericLike;
}

interface Named {
  id: number;
  name: string;
}

const GATEWAY = `${SITE}/gateway/pollingsebi/api/amfi`;

const post = async <T>(path: string, body: unknown): Promise<T> => {
  const response = await request(`${GATEWAY}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === '' ? '' : JSON.stringify(body),
  });
  const payload = (await response.json()) as { validationMsg?: string; data?: T };
  if (payload.validationMsg !== 'SUCCESS' || payload.data == null) {
    throw new Error(`AMFI ${path} did not return data`);
  }
  return payload.data;
};

/**
 * Every open-ended scheme's returns against its benchmark.
 *
 * The page behind this serves one sub-category at a time, so this walks all of
 * them: about 55 small requests.
 */
export const fetchFundPerformance = async (): Promise<{
  reportDate: string;
  rows: PerformanceRow[];
}> => {
  const filters = await post<{ investmentTypeList: Named[]; reportDate: string }>(
    'fundperformancefilters',
    '',
  );

  const rows: PerformanceRow[] = [];
  for (const category of filters.investmentTypeList) {
    const subCategories = await post<Named[]>('getsubcategory', { category: category.id });
    for (const subCategory of subCategories) {
      await delay(400);
      const data = await post<PerformanceRow[]>('fundperformance', {
        maturityType: 1, // open ended
        category: category.id,
        subCategory: subCategory.id,
        mfid: 0, // all fund houses
        reportDate: filters.reportDate,
      });
      for (const row of data) rows.push({ ...row, subCategory: subCategory.name });
    }
  }

  return { reportDate: filters.reportDate, rows };
};

/* ---------------------------------------------------------------------------
 * Total expense ratio
 * ------------------------------------------------------------------------- */

export interface TerEntry {
  direct: number | null;
  regular: number | null;
  asOf: string;
}

/** Latest filed TER per scheme from the rows of AMFI's monthly workbook. */
export const parseTerRows = (rows: string[][]): Map<string, TerEntry> => {
  const header = (rows[0] ?? []).map((cell) => cell.toLowerCase());
  const column = (test: (cell: string) => boolean, label: string): number => {
    const index = header.findIndex(test);
    if (index === -1) throw new Error(`AMFI TER workbook is missing the ${label} column`);
    return index;
  };
  const name = column((cell) => cell === 'scheme name', 'scheme name');
  const date = column((cell) => cell === 'ter date', 'TER date');
  const regular = column((c) => c.startsWith('regular') && c.includes('total ter'), 'regular TER');
  const direct = column((c) => c.startsWith('direct') && c.includes('total ter'), 'direct TER');

  const latest = new Map<string, TerEntry>();
  for (const row of rows.slice(1)) {
    const raw = row[date] ?? '';
    // A date cell arrives as ISO when the workbook styles it, else as a serial.
    const asOf = /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : excelSerialToIso(Number(raw));
    if (!asOf || !row[name]) continue;

    const key = nameKey(row[name]);
    const existing = latest.get(key);
    if (existing && existing.asOf >= asOf) continue;
    latest.set(key, { direct: toNumber(row[direct]), regular: toNumber(row[regular]), asOf });
  }
  return latest;
};

/** One month (`12-2026`) of daily TER filings for every open-ended scheme. ~4 MB, ~30 s. */
export const fetchTer = async (month: string): Promise<Map<string, TerEntry>> => {
  const url =
    `${SITE}/api/populate-te-rdata-revised?MF_ID=All&Month=${month}` +
    '&strCat=-1&strType=1&excel=true';
  const sheets = await readXlsx(await (await request(url)).arrayBuffer());
  return parseTerRows(sheets[0]?.rows ?? []);
};

/* ---------------------------------------------------------------------------
 * Join
 * ------------------------------------------------------------------------- */

const round2 = (value: NumericLike): number | null => {
  const number = toNumber(value);
  return number == null ? null : Math.round(number * 100) / 100;
};

/** Benchmark names differ only in how they say "total return index". */
const benchmarkKey = (name: string): string =>
  squashName(name.toLowerCase().replace(/total return index|\btri\b|\bindex\b/g, ' '));

const isGrowth = (row: NavRow) => !/idcw|dividend|bonus/i.test(row.option);

/** How much history a tracker has, judged by its longest populated return. */
const historyRank = (row: PerformanceRow): number =>
  [
    row.return1YearDirect ?? row.return1YearRegular,
    row.return3YearDirect ?? row.return3YearRegular,
    row.return5YearDirect ?? row.return5YearRegular,
    row.return10YearDirect ?? row.return10YearRegular,
  ].filter((value) => toNumber(value) != null).length;

export interface AmfiJoinStats {
  funds: number;
  withNav: number;
  withPerformance: number;
  withBenchmarkReturn: number;
  withTer: number;
  withProxy: number;
  navMismatches: number;
}

export const buildAmfiDataset = (input: {
  schemeCodes: number[];
  navRows: NavRow[];
  reportDate: string;
  performance: PerformanceRow[];
  ter: Map<string, TerEntry>;
}): { dataset: AmfiDataset; stats: AmfiJoinStats } => {
  const navByCode = new Map(input.navRows.map((row) => [row.schemeCode, row]));
  const performanceByName = new Map(input.performance.map((row) => [nameKey(row.schemeName), row]));

  // Scheme name → the NAV row to chart it with: direct growth where one exists
  // (index funds), otherwise the only growth row (ETFs have no plans).
  const trackerRow = new Map<string, NavRow>();
  for (const row of input.navRows) {
    if (!isGrowth(row)) continue;
    const key = nameKey(row.schemeName);
    if (!trackerRow.has(key) || row.plan === 'Direct Plan') trackerRow.set(key, row);
  }

  // ponytail: one tracker per benchmark, the one with the longest history then
  // the largest AUM. Averaging several trackers would damp tracking error; do
  // that if a single tracker ever proves unrepresentative.
  const proxies = new Map<string, { code: number; row: PerformanceRow }>();
  for (const row of input.performance) {
    if (!/index|etf/i.test(row.subCategory) || !row.benchmark) continue;
    const nav = trackerRow.get(nameKey(row.schemeName));
    if (!nav) continue;

    const key = benchmarkKey(row.benchmark);
    const best = proxies.get(key);
    const better =
      !best ||
      historyRank(row) > historyRank(best.row) ||
      (historyRank(row) === historyRank(best.row) &&
        (toNumber(row.dailyAUM) ?? 0) > (toNumber(best.row.dailyAUM) ?? 0));
    if (better) proxies.set(key, { code: nav.schemeCode, row });
  }

  const stats: AmfiJoinStats = {
    funds: input.schemeCodes.length,
    withNav: 0,
    withPerformance: 0,
    withBenchmarkReturn: 0,
    withTer: 0,
    withProxy: 0,
    navMismatches: 0,
  };
  const funds: Record<string, AmfiFund> = {};
  const horizons = (y1: NumericLike, y3: NumericLike, y5: NumericLike, y10: NumericLike): HorizonReturns =>
    ({ y1: round2(y1), y3: round2(y3), y5: round2(y5), y10: round2(y10) });

  for (const schemeCode of input.schemeCodes) {
    const nav = navByCode.get(schemeCode);
    if (!nav) continue;
    stats.withNav++;

    const key = nameKey(nav.schemeName);
    const row = performanceByName.get(key);
    const ter = input.ter.get(key);
    const proxy = row?.benchmark ? proxies.get(benchmarkKey(row.benchmark)) : undefined;

    if (row) {
      stats.withPerformance++;
      if (toNumber(row.return1YearBenchmark) != null) stats.withBenchmarkReturn++;
      const direct = toNumber(row.navDirect);
      if (direct != null && Math.abs(direct - nav.nav) > 0.006) stats.navMismatches++;
    }
    if (ter) stats.withTer++;

    const fund: AmfiFund = {
      isin: nav.isin,
      benchmark: row?.benchmark ?? null,
      returns: horizons(row?.return1YearDirect, row?.return3YearDirect, row?.return5YearDirect, row?.return10YearDirect),
      benchmarkReturns: horizons(row?.return1YearBenchmark, row?.return3YearBenchmark, row?.return5YearBenchmark, row?.return10YearBenchmark),
      informationRatio: horizons(row?.ir1YrDirect, row?.ir3YrDirect, row?.ir5YrDirect, row?.ir10YrDirect),
    };
    if (ter) fund.ter = ter;
    if (proxy && proxy.code !== schemeCode) {
      fund.proxyCode = proxy.code;
      stats.withProxy++;
    }
    funds[String(schemeCode)] = fund;
  }

  return {
    dataset: {
      generatedAt: new Date().toISOString(),
      reportDate: amfiDateToIso(input.reportDate) ?? input.reportDate,
      count: Object.keys(funds).length,
      funds,
    },
    stats,
  };
};
