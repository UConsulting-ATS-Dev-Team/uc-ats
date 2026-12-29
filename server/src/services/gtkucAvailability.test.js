import { describe, it, expect, vi, beforeEach } from 'vitest';
import { openAvailability } from './gtkucAvailability.js';

const { tx } = vi.hoisted(() => ({
  tx: { $queryRaw: vi.fn(), meetingSlot: { findMany: vi.fn(), createManyAndReturn: vi.fn() } },
}));
vi.mock('../prismaClient.js', () => ({ default: { $transaction: (run) => run(tx) } }));

const now = new Date('2027-01-01T00:00:00Z');
const open = (overrides = {}) =>
  openAvailability({ memberId: 'm1', location: ' Kerckhoff ', capacity: 2, startTimes: ['2027-01-05T10:00', '2027-01-05T10:30'], now, ...overrides });

beforeEach(() => {
  vi.clearAllMocks();
  tx.meetingSlot.findMany.mockResolvedValue([]);
  tx.meetingSlot.createManyAndReturn.mockImplementation(async ({ data }) => data.map((row, i) => ({ id: `s${i}`, ...row })));
});

describe('openAvailability', () => {
  it('opens a half-hour slot at every picked time', async () => {
    const { created, skipped } = await open();
    expect(skipped).toBe(0);
    expect(created).toMatchObject([
      { memberId: 'm1', location: 'Kerckhoff', capacity: 2, startTime: new Date('2027-01-05T18:00:00Z'), endTime: new Date('2027-01-05T18:30:00Z') },
      { startTime: new Date('2027-01-05T18:30:00Z'), endTime: new Date('2027-01-05T19:00:00Z') },
    ]);
  });

  it('skips times that overlap a slot the member has, including one with no end time', async () => {
    tx.meetingSlot.findMany.mockResolvedValue([{ startTime: new Date('2027-01-05T18:15:00Z'), endTime: null }]);
    const { created, skipped } = await open({ startTimes: ['2027-01-05T10:00', '2027-01-05T10:30', '2027-01-05T11:00'] });
    expect(skipped).toBe(2);
    expect(created).toHaveLength(1);
  });

  it('does not treat back-to-back slots as overlapping', async () => {
    tx.meetingSlot.findMany.mockResolvedValue([{ startTime: new Date('2027-01-05T17:30:00Z'), endTime: new Date('2027-01-05T18:00:00Z') }]);
    expect((await open()).skipped).toBe(0);
  });

  it('counts a time sent twice once', async () => {
    const { created } = await open({ startTimes: ['2027-01-05T10:00', '2027-01-05T10:00'] });
    expect(created).toHaveLength(1);
  });

  it('writes nothing when every time is already open', async () => {
    tx.meetingSlot.findMany.mockResolvedValue([{ startTime: new Date('2027-01-05T18:00:00Z'), endTime: new Date('2027-01-05T19:00:00Z') }]);
    expect(await open()).toEqual({ created: [], skipped: 2 });
    expect(tx.meetingSlot.createManyAndReturn).not.toHaveBeenCalled();
  });

  it.each([
    ['no location', { location: '  ' }],
    ['no times', { startTimes: [] }],
    ['too many spots', { capacity: 11 }],
    ['spots that are not a number', { capacity: '2' }],
    ['a time outside the window', { startTimes: ['2027-01-20T10:00'] }],
    ['a time that has passed', { now: new Date('2027-01-06T00:00:00Z') }],
  ])('refuses %s', async (_, overrides) => {
    await expect(open(overrides)).rejects.toMatchObject({ status: 400 });
    expect(tx.meetingSlot.createManyAndReturn).not.toHaveBeenCalled();
  });
});
