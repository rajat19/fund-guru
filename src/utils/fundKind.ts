import { MutualFund } from '@/types/mutualFund';

/**
 * What a fund is, and who it can fairly be compared with
 * =====================================================
 *
 * A percentile only means something inside a group of funds that are trying to
 * do the same thing. The feed's sub-category is not that group. Measured on the
 * September 2026 dataset (1,553 funds):
 *
 *  - 'Large Cap' was 78 trackers and 34 active funds, and its ten best scores
 *    were ten copies of the Nifty Next 50.
 *  - 'Sectoral' is four unrelated sectors. Which sector a fund is in explained
 *    72-81% of the variance in its 1Y/3Y/5Y return and about half its score.
 *  - 'Target Maturity' returns are set by the maturity year (rank correlation
 *    -0.85 with 1Y return); the top ten were nine 2027 funds and one 2026 fund.
 *
 * So the peer group is built from what the fund actually does: a tracker is
 * compared with funds on the same index, a sector fund with funds in the same
 * sector, and funds-of-funds and locked-in schemes are kept out of the ordinary
 * groups they happen to be filed under.
 */

export type FundKind = 'tracker' | 'fundOfFunds' | 'active';

/**
 * Index funds and ETFs, detected by name and sub-category since the feed
 * carries no passive flag. Deliberately absent is anything about "smart beta"
 * or "factor" on its own — those only count when the scheme names the index.
 */
const PASSIVE_NAME_FORMS = /\b(index|etf|nifty|sensex|bse\s*\d|nasdaq|s&p)\b/i;

export const isPassive = (fund: MutualFund): boolean =>
  PASSIVE_NAME_FORMS.test(fund.schemeName ?? '') ||
  PASSIVE_NAME_FORMS.test(fund.subCategory ?? '') ||
  /index|etf/i.test(fund.subCategory ?? '');

/** Sub-categories where every scheme tracks one thing, whatever its name says. */
const COMMODITY_TRACKERS = new Set(['Gold', 'Silver']);
const TARGET_MATURITY = 'Target Maturity';

const FUND_OF_FUNDS_NAME = /\bfof\b|fund of funds?/i;

const subCategoryOf = (fund: MutualFund): string =>
  (fund.subCategory && fund.subCategory.trim()) || fund.category || 'Others';

export const fundKindOf = (fund: MutualFund): FundKind => {
  const sub = subCategoryOf(fund);
  if (isPassive(fund) || COMMODITY_TRACKERS.has(sub) || sub === TARGET_MATURITY) return 'tracker';
  // After the tracker test on purpose: an ETF FoF is a tracker with a wrapper,
  // an "Active FoF" or "Omni FoF" is an allocation product.
  if (FUND_OF_FUNDS_NAME.test(fund.schemeName ?? '')) return 'fundOfFunds';
  return 'active';
};

/**
 * The index a tracker follows, normalised so "NIFTY 50 Total Return Index" and
 * "Nifty 50 TRI" land in one group. Null when the feed gave no benchmark.
 */
export const trackedIndex = (fund: MutualFund): string | null => {
  const name = (fund.benchmarkName ?? '')
    .replace(/total return index|\btri\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // Whitespace is already collapsed to single spaces, so one optional space
    // is all that can sit before a trailing "index".
    .replace(/ ?\bindex$/i, '')
    .toUpperCase();
  return name || null;
};

/** Peer group of the trackers on `index`, as `trackedIndex` spells it. */
export const indexGroupKey = (index: string): string => `${index} index`;

const maturityYearOf = (fund: MutualFund): string | null => {
  const years = (fund.schemeName ?? '').match(/\b20[2-9]\d\b/g);
  return years ? years[years.length - 1] : null;
};

/**
 * What a target-maturity fund lends to, read from its benchmark. Two funds
 * maturing in the same year are only comparable when they hold the same kind of
 * bond: grouped by year alone, every gilt fund sat at the bottom of its group
 * and the score was ranking credit risk taken.
 *
 * ponytail: four buckets by keyword. Almost every one of these funds has an
 * index of its own (73 indices for 89 funds), so grouping by exact index would
 * leave nearly all of them without a peer. Mixes such as 70:30 and 30:70 share
 * a bucket; split them if the groups ever get large enough to afford it.
 */
const bondTypeOf = (fund: MutualFund): string | null => {
  const benchmark = fund.benchmarkName ?? '';
  const gilt = /gilt|g-?sec/i.test(benchmark);
  const sdl = /sdl/i.test(benchmark);
  if (/psu|cpse|aaa|bharat bond|financial/i.test(benchmark)) return 'PSU & corporate';
  if (gilt && sdl) return 'Gilt & SDL';
  if (sdl) return 'SDL';
  return gilt ? 'Gilt' : null;
};

/**
 * The group a tracker is comparable within, or null when the data does not say
 * what it tracks — in which case it has no peers and cannot be ranked.
 */
export const trackerGroupOf = (fund: MutualFund): string | null => {
  const sub = subCategoryOf(fund);
  if (COMMODITY_TRACKERS.has(sub)) return sub;
  if (sub === TARGET_MATURITY) {
    const year = maturityYearOf(fund);
    const bondType = bondTypeOf(fund);
    return year && bondType ? `${TARGET_MATURITY} ${year} ${bondType}` : null;
  }
  const index = trackedIndex(fund);
  return index ? indexGroupKey(index) : null;
};

/** Sub-categories that are a bet on one part of the market rather than a fund style. */
export const isSectorBet = (fund: MutualFund): boolean =>
  ['Sectoral', 'Thematic'].includes(subCategoryOf(fund));

/** Sector buckets in the feed that say nothing about what the fund invests in. */
const NON_SECTORS = new Set(['Others', 'Unspecified', 'Diversified']);

/** The equity sector holding the most of the portfolio, or null without data. */
export const dominantSectorOf = (fund: MutualFund): string | null => {
  let best: string | null = null;
  let bestWeight = 0;
  for (const [sector, weight] of Object.entries(fund.sectors?.equitySectors ?? {})) {
    if (NON_SECTORS.has(sector) || !(weight > bestWeight)) continue;
    best = sector;
    bestWeight = weight;
  }
  return best;
};

/**
 * Themes, read from the scheme name. First match wins, so order matters.
 *
 * Banking, healthcare and international funds are filed under 'Sectoral' or
 * their own sub-categories in the feed, so they have no row here.
 *
 * ponytail: a hand-kept keyword table, because the feed files every theme under
 * one 'Thematic' label. On the 2026-09 dataset it explained 39-59% of thematic
 * return variance and left 25 of 204 funds unclassified. Replace it with the
 * fund's own benchmark index once index data is ingested.
 */
const THEMES: Array<[string, RegExp]> = [
  ['Innovation', /innovat/i],
  ['Technology', /\bit\b|tech|digital|internet/i],
  ['Infrastructure', /infra|housing|realty|real estate|construction/i],
  ['Consumption', /consum|fmcg|rural/i],
  ['Energy & Resources', /energy|power|oil|gas|natural resources|commodit|metal/i],
  ['Manufacturing', /manufactur|make in india|industrial/i],
  ['PSU', /\bpsu\b|cpse|public sector/i],
  ['Transport', /auto|transport|logistic|mobility/i],
  ['Defence', /defen[cs]e/i],
  ['MNC', /\bmnc\b/i],
  ['ESG', /esg|sustain|responsible/i],
  ['Business Cycle', /business cycle|special|opportunit/i],
  ['Quant & Factor', /quant|momentum|low vol|quality|alpha|factor|equal weight|value/i],
  ['Dividend Yield', /dividend/i],
];

/**
 * The scheme name without the fund house it opens with. "Bank of India
 * Consumption Fund" is not a banking fund and "Quantum Ethical Fund" is not a
 * quant fund; only the words after the house say what a scheme invests in.
 *
 * Shared leading words rather than the whole house name, because the two do not
 * always match: Kotak Mahindra's schemes are named "Kotak ...".
 */
const nameWithoutHouse = (fund: MutualFund): string => {
  const name = (fund.schemeName ?? '').split(/\s+/);
  const house = (fund.fundHouse ?? '').toLowerCase().split(/\s+/);
  let shared = 0;
  while (shared < name.length && name[shared].toLowerCase() === house[shared]) shared++;
  return name.slice(shared).join(' ');
};

const themeOf = (fund: MutualFund): string | null => {
  const name = nameWithoutHouse(fund);
  return THEMES.find(([, pattern]) => pattern.test(name))?.[0] ?? null;
};

/**
 * Thematic funds that no theme claimed. Not a peer group: an IPO fund, an
 * ethical fund and a conglomerate fund share nothing but this label, so the
 * scoring engine gives them no peers at all.
 */
export const UNGROUPED_THEMATIC = 'Thematic (other)';

/**
 * Peer group key: the set of funds this one is percentile-ranked against. Also
 * shown to the user ("Top 5% of Financial sector"), so it has to read as a
 * label.
 */
export const peerGroupKey = (fund: MutualFund): string => {
  const sub = subCategoryOf(fund);
  const kind = fundKindOf(fund);

  if (kind === 'tracker') return trackerGroupOf(fund) ?? `${sub} index (benchmark unknown)`;
  if (kind === 'fundOfFunds') return `${sub} FoF`;

  // Children's and retirement schemes: a five-year lock-in is a different
  // product from the open-ended funds in the same sub-category. ELSS is the
  // exception because there the lock-in is the category.
  if (fund.lockInMonths && sub !== 'ELSS') return `${sub} (lock-in)`;

  if (sub === 'Sectoral') {
    const sector = dominantSectorOf(fund);
    return sector ? `${sector} sector` : sub;
  }
  if (sub === 'Thematic') {
    const theme = themeOf(fund);
    return theme ? `${theme} theme` : UNGROUPED_THEMATIC;
  }
  return sub;
};
