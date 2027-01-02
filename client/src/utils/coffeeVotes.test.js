import { describe, it, expect } from 'vitest';
import { deliberationColumns, discussReasons, pairName, rankCandidates, rubricText } from './coffeeVotes';

const person = (name, average, extra = {}) => ({
  applicationId: name, name, average, total: 40, cumulative: 50, voters: 10, stars: 0, counts: { YES: 5, MAYBE_YES: 5, MAYBE_NO: 0, NO: 0 }, ...extra,
});

describe('rankCandidates', () => {
  it('breaks a tie on points by average, and puts people with no votes last', () => {
    const rows = [person('Low', 2, { total: 30 }), person('None', null, { voters: 0, total: 0 }), person('High', 3, { total: 30 })];
    expect(rankCandidates(rows, 'total').map((row) => row.name)).toEqual(['High', 'Low', 'None']);
    expect(rankCandidates(rows, 'cumulative').at(-1).name).toBe('None');
  });
});

it('settles equal averages on the close call traits before points', () => {
  const rows = [person('More points', 3, { total: 42, tieBreak: 3 }), person('Stronger traits', 3, { total: 36, tieBreak: 4.5 })];
  expect(rankCandidates(rows).map((row) => row.name)).toEqual(['Stronger traits', 'More points']);
});

it('totals one member\'s rubric only once every trait is scored', () => {
  const rubric = [{ key: 'a', weight: 6 }, { key: 'b', weight: 4 }];
  expect([{}, { a: 5 }, { a: 5, b: 2 }].map((scores) => rubricText(rubric, scores))).toEqual(['', '1 of 2 scored', '38 / 50']);
});

describe('discussReasons', () => {
  const at = (rank, extra) => discussReasons({ ...person('A', 3, extra), rank }, 16);
  it('picks the three on each side of the line', () => {
    expect([13, 14, 16, 17, 19, 20].map((rank) => at(rank).length)).toEqual([0, 1, 1, 1, 1, 0]);
  });
  it('picks starred people below the line, split votes, and people few members met', () => {
    expect(at(1, { stars: 5 })).toEqual([]);
    expect(at(30, { stars: 3 })).toEqual(['3 stars, but below the line']);
    expect(at(1, { counts: { YES: 3, MAYBE_YES: 0, MAYBE_NO: 0, NO: 3 } })).toEqual(['Split: 3 Yes, 3 No']);
    expect(at(1, { voters: 6 })).toEqual(['Only 6 members voted']);
  });
});

describe('deliberationColumns', () => {
  const people = Array.from({ length: 12 }, (_, i) => person(`P${String(i + 1).padStart(2, '0')}`, 4 - i / 10));
  const names = (rows) => rows.map((row) => row.name);
  it('puts everyone in exactly one column, and lets recruitment move anyone', () => {
    const columns = deliberationColumns(people, { by: 'average', spots: 6, overrides: { P01: true, P06: false, P07: false } });
    expect(names(columns.above)).toEqual(['P02', 'P03', 'P06']);
    expect(names(columns.discuss)).toEqual(['P01', 'P04', 'P05', 'P08', 'P09']);
    expect(names(columns.below)).toEqual(['P07', 'P10', 'P11', 'P12']);
    expect(columns.discuss[0].reasons).toEqual(['Added by recruitment']);
  });
});

it('shows a pair label with its arrow', () => {
  expect([pairName('9A'), pairName('9B'), pairName(null)]).toEqual(['9↑', '9↓', null]);
});
