import { describe, it, expect } from 'vitest';
import { buildSchedule, pairsMet, parsePair, tableCount, tableFor } from './rotation.js';

const labels = Array.from({ length: 8 }, (_, i) => [`${i + 1}A`, `${i + 1}B`]).flat();

describe('coffee chat rotation', () => {
  it('reads a label as a number and a direction', () => {
    expect(parsePair('9A')).toMatchObject({ number: 9, up: true, name: '9↑' });
    expect(parsePair('9B')).toMatchObject({ number: 9, up: false, name: '9↓' });
    expect(parsePair(null)).toBeNull();
    expect(parsePair('A9')).toBeNull();
  });

  it('starts each pair at its own table, then moves up or down and loops around', () => {
    expect([1, 2, 3].map((round) => tableFor('7A', round, 8))).toEqual([7, 8, 1]);
    expect([1, 2, 3].map((round) => tableFor('2B', round, 8))).toEqual([2, 1, 8]);
  });

  it('puts one pair going each way at every table in every round', () => {
    const schedule = buildSchedule(labels, 7);
    for (const rounds of Object.values(schedule)) {
      expect(rounds).toHaveLength(7);
      rounds.forEach((pairs) => expect(pairs.map((label) => parsePair(label).up).sort()).toEqual([false, true]));
      expect(new Set(rounds.flat()).size).toBe(14);
    }
  });

  it('never runs more rounds than there are tables', () => {
    expect(buildSchedule(['1A', '1B', '2A', '2B', '3A'], 7)[1]).toHaveLength(3);
  });

  it('keeps an odd pair out alone, and ignores people without a pair', () => {
    const schedule = buildSchedule(['1A', '1B', '2A', null], 2);
    expect(schedule).toEqual({ 1: [['1A', '1B'], ['2A']], 2: [['2A'], ['1A', '1B']] });
    expect(pairsMet(schedule, 2)).toEqual(['2A', '1A', '1B']);
    expect(tableCount([null])).toBe(0);
    expect(buildSchedule([], 7)).toEqual({});
  });
});
