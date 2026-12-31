import { describe, expect, it } from 'vitest';
import {
  dominantSectorOf,
  fundKindOf,
  peerGroupKey,
  trackedIndex,
  trackerGroupOf,
} from '@/utils/fundKind';
import { makeFund } from '@/utils/__fixtures__/fund';

describe('fundKindOf', () => {
  it('reads index funds and ETFs from the name', () => {
    expect(fundKindOf(makeFund({ schemeName: 'UTI Nifty 50 Index Fund Direct Growth' }))).toBe(
      'tracker',
    );
    expect(fundKindOf(makeFund({ schemeName: 'Mirae Asset BSE 200 ETF Direct Growth' }))).toBe(
      'tracker',
    );
  });

  it('treats gold, silver and target-maturity schemes as trackers whatever they are called', () => {
    expect(fundKindOf(makeFund({ schemeName: 'SBI Gold Fund', subCategory: 'Gold' }))).toBe(
      'tracker',
    );
    expect(
      fundKindOf(makeFund({ schemeName: 'Some PSU Bond Plus 2027', subCategory: 'Target Maturity' })),
    ).toBe('tracker');
  });

  it('separates an allocation fund-of-funds from an ETF wrapper', () => {
    expect(fundKindOf(makeFund({ schemeName: 'HDFC Multi Asset Active FoF Direct Growth' }))).toBe(
      'fundOfFunds',
    );
    expect(fundKindOf(makeFund({ schemeName: 'SBI Nifty Next 50 ETF FoF Direct Growth' }))).toBe(
      'tracker',
    );
  });

  it('calls everything else active', () => {
    expect(fundKindOf(makeFund({ schemeName: 'Parag Parikh Flexi Cap Fund Direct Growth' }))).toBe(
      'active',
    );
  });
});

describe('trackedIndex', () => {
  it('puts the spellings of one index in one group', () => {
    const names = ['NIFTY 50 Total Return Index', 'Nifty 50 TRI', 'NIFTY 50', ' Nifty  50 Index '];
    expect(new Set(names.map((benchmarkName) => trackedIndex(makeFund({ benchmarkName })))).size).toBe(
      1,
    );
  });

  it('drops only a trailing whole-word "index"', () => {
    const index = (benchmarkName: string) => trackedIndex(makeFund({ benchmarkName }));

    expect(index('CRISIL-IBX Financial Services 3 to 6 Months Debt Index')).toBe(
      'CRISIL-IBX FINANCIAL SERVICES 3 TO 6 MONTHS DEBT',
    );
    expect(index('Nifty 50\t \n Index')).toBe('NIFTY 50');
    // In the middle of the name it is part of the name.
    expect(index('CRISIL IBX Gilt Index - April 2028')).toBe('CRISIL IBX GILT INDEX - APRIL 2028');
    // Not a whole word.
    expect(index('Nifty Reindex')).toBe('NIFTY REINDEX');
    expect(index('Index')).toBeNull();
  });

  it('is null without a benchmark, so the tracker has no group', () => {
    const fund = makeFund({ schemeName: 'X Nifty 50 Index Fund', benchmarkName: ' ' });
    expect(trackedIndex(fund)).toBeNull();
    expect(trackerGroupOf(fund)).toBeNull();
  });
});

describe('dominantSectorOf', () => {
  it('ignores the feed buckets that are not sectors', () => {
    const fund = makeFund({ sectors: { equitySectors: { Others: 60, Financial: 30, Technology: 10 } } });
    expect(dominantSectorOf(fund)).toBe('Financial');
  });

  it('is null without sector data', () => {
    expect(dominantSectorOf(makeFund())).toBeNull();
  });
});

describe('peerGroupKey', () => {
  it('compares a tracker with funds on the same index, not with its sub-category', () => {
    const tracker = makeFund({
      schemeName: 'UTI Nifty 50 Index Fund',
      subCategory: 'Large Cap',
      benchmarkName: 'NIFTY 50 Total Return Index',
    });
    const active = makeFund({ schemeName: 'Some Large Cap Fund', subCategory: 'Large Cap' });

    expect(peerGroupKey(tracker)).toBe('NIFTY 50 index');
    expect(peerGroupKey(active)).toBe('Large Cap');
  });

  it('groups target-maturity funds by the year they mature and the bonds they hold', () => {
    const fund = (schemeName: string, benchmarkName: string | null) =>
      makeFund({ schemeName, benchmarkName, subCategory: 'Target Maturity' });
    const group = (schemeName: string, benchmarkName: string | null) =>
      peerGroupKey(fund(schemeName, benchmarkName));

    // Same year, different lender: a gilt fund and a PSU bond fund are not peers.
    expect(group('X Gilt April 2028 Index Fund', 'CRISIL IBX Gilt Index - April 2028')).toBe(
      'Target Maturity 2028 Gilt',
    );
    expect(group('X G-Sec Oct 2028 Index Fund', 'Nifty G-Sec Oct 2028 Index')).toBe(
      'Target Maturity 2028 Gilt',
    );
    expect(group('Y SDL Apr 2028 Fund', 'Nifty SDL Plus AAA PSU Bond Apr 2028 75:25 Index')).toBe(
      'Target Maturity 2028 PSU & corporate',
    );
    expect(group('Z SDL June 2028 Fund', 'Nifty SDL June 2028 Index')).toBe(
      'Target Maturity 2028 SDL',
    );
    expect(group('W 2028 Fund', 'CRISIL IBX 50:50 Gilt Plus SDL Index - June 2028')).toBe(
      'Target Maturity 2028 Gilt & SDL',
    );
    // No benchmark, no way to say what it holds.
    expect(trackerGroupOf(fund('V Target Maturity 2028 Fund', null))).toBeNull();
  });

  it('says so when a tracker cannot be placed', () => {
    const fund = makeFund({ schemeName: 'X Nifty 50 Index Fund', subCategory: 'Large Cap' });
    expect(peerGroupKey(fund)).toBe('Large Cap index (benchmark unknown)');
  });

  it('splits sectoral funds by the sector they actually hold', () => {
    const fund = (sector: string) =>
      makeFund({ subCategory: 'Sectoral', sectors: { equitySectors: { [sector]: 90, Others: 10 } } });

    expect(peerGroupKey(fund('Financial'))).toBe('Financial sector');
    expect(peerGroupKey(fund('Healthcare'))).toBe('Healthcare sector');
    expect(peerGroupKey(makeFund({ subCategory: 'Sectoral' }))).toBe('Sectoral');
  });

  it('splits thematic funds by the theme in the name', () => {
    const fund = (schemeName: string) => makeFund({ schemeName, subCategory: 'Thematic' });

    expect(peerGroupKey(fund('HDFC Defence Fund Direct Growth'))).toBe('Defence theme');
    expect(peerGroupKey(fund('Kotak Manufacture in India Fund'))).toBe('Manufacturing theme');
    expect(peerGroupKey(fund('Kotak Pioneer Fund Direct Growth'))).toBe('Thematic (other)');
    expect(peerGroupKey(fund('Axis Innovation Fund Direct Growth'))).toBe('Innovation theme');
  });

  it('reads the theme from the scheme, not from the fund house that opens its name', () => {
    const fund = (schemeName: string, fundHouse: string) =>
      makeFund({ schemeName, fundHouse, subCategory: 'Thematic' });

    expect(
      peerGroupKey(fund('Bank of India Consumption Fund', 'Bank of India Mutual Fund')),
    ).toBe('Consumption theme');
    expect(peerGroupKey(fund('Quantum Ethical Fund', 'Quantum Mutual Fund'))).toBe(
      'Thematic (other)',
    );
    // The house name is only dropped where it leads; a quant fund is still one.
    expect(peerGroupKey(fund('Quant Quantamental Fund', 'Quant Mutual Fund'))).toBe(
      'Quant & Factor theme',
    );
    // House and scheme do not always open the same way.
    expect(peerGroupKey(fund('Kotak MNC Fund', 'Kotak Mahindra Mutual Fund'))).toBe('MNC theme');
  });

  it('keeps locked-in schemes out of the open-ended group, except ELSS', () => {
    expect(peerGroupKey(makeFund({ subCategory: 'Flexi Cap', lockInMonths: 60 }))).toBe(
      'Flexi Cap (lock-in)',
    );
    expect(peerGroupKey(makeFund({ subCategory: 'ELSS', lockInMonths: 36 }))).toBe('ELSS');
  });

  it('keeps funds-of-funds out of the group they are filed under', () => {
    const fund = makeFund({
      schemeName: 'HDFC Multi Asset Active FoF',
      subCategory: 'Multi Asset Allocation',
    });
    expect(peerGroupKey(fund)).toBe('Multi Asset Allocation FoF');
  });
});
