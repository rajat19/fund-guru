import { describe, expect, it } from 'vitest';
import {
  amfiDateToIso,
  buildAmfiDataset,
  nameKey,
  parseNavReport,
  parseTerRows,
  type PerformanceRow,
} from './amfi';

// Real lines from AMFI's dated history report, 23-Dec-2026.
const NAV_REPORT = `Scheme Code;Scheme Name;Plan;Option;ISIN Div Payout/ISIN Growth;ISIN Div Reinvestment;Net Asset Value;Date

Open Ended Schemes ( Equity Scheme - Mid Cap Fund )

Axis Mutual Fund
120505;Axis Midcap Fund;Direct Plan;Growth Option;INF846K01EH3;;148.91;23-Dec-2026
120504;Axis Midcap Fund;Direct Plan;IDCW;INF846K01EI1;INF846K01EJ9;55.12;23-Dec-2026
147625;Motilal Oswal Nifty Midcap 150 Index Fund;Direct Plan;Growth;INF247L01957;;27.9439;23-Dec-2026
152106;Motilal Oswal Nifty Midcap 150 ETF;;;INF247L01BU1;;24.4537;23-Dec-2026
999999;Broken Fund;Direct Plan;Growth;-;;N.A.;23-Dec-2026
`;

const performanceRow = (overrides: Partial<PerformanceRow>): PerformanceRow => ({
  schemeName: '',
  subCategory: 'Mid Cap',
  benchmark: 'Nifty Midcap 150 TRI',
  navDate: '23-Dec-2026',
  navDirect: null,
  dailyAUM: 100,
  return1YearDirect: null,
  return3YearDirect: null,
  return5YearDirect: null,
  return10YearDirect: null,
  return1YearRegular: null,
  return3YearRegular: null,
  return5YearRegular: null,
  return10YearRegular: null,
  return1YearBenchmark: null,
  return3YearBenchmark: null,
  return5YearBenchmark: null,
  return10YearBenchmark: null,
  ir1YrDirect: null,
  ir3YrDirect: null,
  ir5YrDirect: null,
  ir10YrDirect: null,
  ...overrides,
});

describe('parseNavReport', () => {
  it('resolves columns from the header and skips non-data lines', () => {
    const rows = parseNavReport(NAV_REPORT);
    expect(rows).toHaveLength(4); // the N.A. NAV is dropped
    expect(rows[0]).toEqual({
      schemeCode: 120505,
      schemeName: 'Axis Midcap Fund',
      plan: 'Direct Plan',
      option: 'Growth Option',
      isin: 'INF846K01EH3',
      nav: 148.91,
      date: '2026-12-23',
    });
  });

  it('reads NAVAll.txt, which orders the same columns differently', () => {
    const navAll =
      'Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Plan;Option;Net Asset Value;Date\n' +
      "135762;INF846K01WO1;-;Axis Children's Fund;Direct Plan;Growth Option;31.4089;24-Dec-2026\n";
    expect(parseNavReport(navAll)[0]).toMatchObject({ schemeCode: 135762, nav: 31.4089, isin: 'INF846K01WO1' });
  });

  it('throws when a column disappears rather than reading shifted data', () => {
    expect(() => parseNavReport('Scheme Code;Scheme Name;Net Asset Value;Date\n')).toThrow(/missing "plan"/);
  });
});

describe('nameKey', () => {
  it('collapses the renderings different AMFI feeds use for one scheme', () => {
    expect(nameKey('Invesco India Large &amp; Mid Cap Fund')).toBe(nameKey('Invesco India Large & Mid Cap Fund'));
    expect(nameKey('Motilal Oswal Nifty 500 Index Fund (MOFNIFTY500)')).toBe(
      nameKey('Motilal Oswal Nifty 500 Index Fund'),
    );
    expect(nameKey('Nifty 50 Index Fund')).not.toBe(nameKey('Nifty 500 Index Fund'));
  });
});

describe('parseTerRows', () => {
  it('keeps the latest filing per scheme, from serial or ISO dates', () => {
    const ter = parseTerRows([
      ['NSDL Scheme Code', 'Scheme Name', 'TER Date', 'Regular Plan - Total TER (%)', 'Direct Plan - Total TER (%)'],
      ['X', 'Axis Midcap Fund', '46327', '1.74', '0.77'],
      ['X', 'Axis Midcap Fund', '2026-11-30', '1.74', '0.81'],
    ]);
    expect(ter.get(nameKey('Axis Midcap Fund'))).toEqual({ direct: 0.81, regular: 1.74, asOf: '2026-11-30' });
  });
});

describe('buildAmfiDataset', () => {
  const build = () =>
    buildAmfiDataset({
      schemeCodes: [120505, 147625, 111111],
      navRows: parseNavReport(NAV_REPORT),
      reportDate: '23-Dec-2026',
      ter: new Map([[nameKey('Axis Midcap Fund'), { direct: 0.81, regular: 1.74, asOf: '2026-12-23' }]]),
      performance: [
        performanceRow({
          schemeName: 'Axis Midcap Fund',
          navDirect: 148.91,
          return1YearDirect: 12.004,
          return1YearBenchmark: 9.5,
          ir1YrDirect: 0.4567,
        }),
        performanceRow({
          schemeName: 'Motilal Oswal Nifty Midcap 150 Index Fund',
          subCategory: 'Index Funds ETFs',
          navDirect: 27.9439,
          return1YearDirect: 9.1,
          return3YearDirect: 14,
        }),
        // More AUM but less history: must lose to the index fund above.
        performanceRow({
          schemeName: 'Motilal Oswal Nifty Midcap 150 ETF',
          subCategory: 'Index Funds ETFs',
          benchmark: 'NIFTY Midcap 150 Total Return Index',
          dailyAUM: 9999,
          return1YearRegular: 9.3,
        }),
      ],
    });

  it('joins code → NAV row → scheme name → performance and TER', () => {
    const { dataset, stats } = build();
    expect(dataset.reportDate).toBe('2026-12-23');
    expect(dataset.funds['120505']).toEqual({
      isin: 'INF846K01EH3',
      benchmark: 'Nifty Midcap 150 TRI',
      returns: { y1: 12, y3: null, y5: null, y10: null },
      benchmarkReturns: { y1: 9.5, y3: null, y5: null, y10: null },
      informationRatio: { y1: 0.46, y3: null, y5: null, y10: null },
      ter: { direct: 0.81, regular: 1.74, asOf: '2026-12-23' },
      proxyCode: 147625,
    });
    expect(dataset.funds['111111']).toBeUndefined();
    expect(stats).toMatchObject({ funds: 3, withNav: 2, withPerformance: 2, withBenchmarkReturn: 1, navMismatches: 0 });
  });

  it('never names a fund as its own benchmark proxy', () => {
    expect(build().dataset.funds['147625'].proxyCode).toBeUndefined();
  });
});

describe('amfiDateToIso', () => {
  it('converts and rejects', () => {
    expect(amfiDateToIso('02-Jan-2013')).toBe('2013-01-02');
    expect(amfiDateToIso('2013-01-02')).toBeNull();
  });
});
