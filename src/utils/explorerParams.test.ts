import { describe, expect, it } from 'vitest';
import { filtersToSearch, parseExplorerParams } from '@/utils/explorerParams';

const parse = (query: string) => parseExplorerParams(new URLSearchParams(query));

describe('parseExplorerParams', () => {
  it('defaults to Peer Score, descending, page 1, no filters', () => {
    expect(parse('')).toEqual({
      filters: {},
      sort: 'peerScore',
      dir: 'desc',
      page: 1,
      compare: [],
      view: undefined,
    });
  });

  it('reads a full screen back out of a pasted URL', () => {
    const state = parse(
      'category=Equity&searchTerm=flexi+cap&minReturn3Y=15&maxExpenseRatio=0.8&minTrackRecordYears=0' +
        '&sort=expenseRatio&dir=asc&page=3&compare=a,b&view=cards',
    );
    expect(state.filters).toEqual({
      category: 'Equity',
      searchTerm: 'flexi cap',
      minReturn3Y: 15,
      maxExpenseRatio: 0.8,
      // 0 means "any history" and must survive, not read as "absent".
      minTrackRecordYears: 0,
    });
    expect(state).toMatchObject({ sort: 'expenseRatio', dir: 'asc', page: 3, view: 'cards' });
    expect(state.compare).toEqual(['a', 'b']);
  });

  it('degrades junk to defaults instead of throwing', () => {
    const state = parse('sort=bogus&dir=sideways&page=-2&minReturn=abc&minAUM=&compare=a,b,c,d,e');
    expect(state).toMatchObject({ filters: {}, sort: 'peerScore', dir: 'desc', page: 1 });
    expect(state.compare).toHaveLength(4);
  });

  it('round-trips filters through filtersToSearch', () => {
    const filters = { category: 'Debt', minAUM: 500, searchTerm: 'hdfc' };
    expect(parse(filtersToSearch(filters)).filters).toEqual(filters);
  });
});
