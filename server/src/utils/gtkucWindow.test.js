import { describe, it, expect } from 'vitest';
import { windowSlotStart } from './gtkucWindow.js';

const range = { firstDay: '2027-01-04', lastDay: '2027-01-11', dayStart: '09:00', dayEnd: '21:00', slotMinutes: 30 };

describe('windowSlotStart', () => {
  it('reads a time inside the window as Los Angeles time', () => {
    expect(windowSlotStart('2027-01-04T09:00', range).toISOString()).toBe('2027-01-04T17:00:00.000Z');
    expect(windowSlotStart('2027-01-11T20:30', range).toISOString()).toBe('2027-01-12T04:30:00.000Z');
  });

  it.each([
    ['the day before', '2027-01-03T12:00'],
    ['the day after', '2027-01-12T12:00'],
    ['before the day starts', '2027-01-05T08:30'],
    ['a slot that would run past the end', '2027-01-05T21:00'],
    ['off the half hour', '2027-01-05T10:10'],
    ['not a date', 'tomorrow'],
    ['not a string', null],
  ])('refuses %s', (_, value) => {
    expect(windowSlotStart(value, range)).toBeNull();
  });
});
