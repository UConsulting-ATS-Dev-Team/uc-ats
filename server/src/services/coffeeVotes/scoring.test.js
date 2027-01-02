import { describe, it, expect } from 'vitest';
import { isVote, summarizeVotes } from './scoring.js';

const vote = (value, extra = {}) => ({ vote: value, tags: [], starred: false, rubric: {}, ...extra });

describe('summarizeVotes', () => {
  it('scores Yes 4, Maybe-Yes 3, Maybe-No 1 and No 0, and adds the resume round', () => {
    const result = summarizeVotes([vote('YES'), vote('MAYBE_YES'), vote('MAYBE_NO'), vote('NO')], { resumeScore: 16.2 });
    expect(result).toMatchObject({ voters: 4, total: 8, average: 2, cumulative: 24.2, counts: { YES: 1, MAYBE_YES: 1, MAYBE_NO: 1, NO: 1 } });
  });

  it('gives stars and tags no points, and does not count a missing vote as a No', () => {
    const result = summarizeVotes([vote('YES', { tags: ['Curious'] }), vote(null, { starred: true, tags: ['Curious', 'Prepared'] })]);
    expect(result).toMatchObject({ voters: 1, total: 4, average: 4, stars: 1, tags: [{ tag: 'Curious', count: 2 }, { tag: 'Prepared', count: 1 }] });
  });

  const rubric = [{ key: 'a', label: 'A', weight: 6, tieBreak: true }, { key: 'b', label: 'B', weight: 4 }];

  it('weighs each trait average and adds them up', () => {
    const result = summarizeVotes([vote('YES', { rubric: { a: 5, b: 2 } }), vote('NO', { rubric: { a: 4, old: 1 } })], { rubric });
    expect(result.traits.map((trait) => trait.average)).toEqual([4.5, 2]);
    expect(result).toMatchObject({ rubricTotal: 35, tieBreak: 4.5 });
    expect(summarizeVotes([vote('YES', { rubric: { a: 5, b: 5 } })], { rubric }).rubricTotal).toBe(50);
  });

  it('scales past a trait nobody scored instead of counting it as zero', () => {
    expect(summarizeVotes([vote('YES', { rubric: { b: 3 } })], { rubric })).toMatchObject({ rubricTotal: 30, tieBreak: null });
  });

  it('has no average when nobody voted', () => {
    expect(summarizeVotes([])).toMatchObject({ average: null, voters: 0, total: 0, rubricTotal: null, tieBreak: null });
    expect(isVote('UNSURE')).toBe(false);
    expect(isVote('toString')).toBe(false);
  });
});
