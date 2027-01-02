import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../prismaClient.js', () => ({ default: {} }));
vi.mock('../../config.js', () => ({ default: { clientUrl: 'https://ats.test' } }));
const { send, progress } = vi.hoisted(() => ({ send: vi.fn(async () => ({ success: true })), progress: vi.fn() }));
vi.mock('../emailNotifications.js', () => ({ sendCoffeeVoteReminder: send }));
vi.mock('./voting.js', async () => ({
  loadProgress: progress,
  votingState: (voting, now) => (voting.closedAt || (voting.closesAt && voting.closesAt <= now) ? 'CLOSED' : 'OPEN'),
}));
const { dueReminders, sendDueVoteReminders } = await import('./reminders.js');

const at = (time) => new Date(`2027-01-16T${time}:00Z`);
const base = { cycleId: 'c1', closedAt: null, remindersEnabled: true, endReminderSentAt: null, finalReminderSentAt: null, closesAt: at('06:00') };

describe('dueReminders', () => {
  it('sends one when the event ends and one in the last hour', () => {
    expect(dueReminders(base, at('01:00'), at('00:59'))).toEqual([]);
    expect(dueReminders(base, at('01:00'), at('01:00'))).toEqual(['end']);
    expect(dueReminders({ ...base, endReminderSentAt: at('01:00') }, at('01:00'), at('04:59'))).toEqual([]);
    expect(dueReminders({ ...base, endReminderSentAt: at('01:00') }, at('01:00'), at('05:00'))).toEqual(['final']);
  });

  it('sends nothing once closed, when switched off, or long after the event', () => {
    expect(dueReminders(base, at('01:00'), at('06:00'))).toEqual([]);
    expect(dueReminders({ ...base, remindersEnabled: false }, at('01:00'), at('01:00'))).toEqual([]);
    expect(dueReminders({ ...base, closesAt: null }, new Date('2027-01-10T00:00:00Z'), at('01:00'))).toEqual([]);
  });
});

describe('sendDueVoteReminders', () => {
  let voting; let claimed; let client;
  beforeEach(() => {
    vi.clearAllMocks();
    voting = { ...base };
    claimed = 1;
    progress.mockResolvedValue([{ email: 'a@x', name: 'A', missing: 2, starsLeft: 1 }, { email: 'b@x', name: 'B', missing: 0, starsLeft: 0 }]);
    client = {
      coffeeChatVoting: { findMany: async () => [voting], updateMany: vi.fn(async () => ({ count: claimed })) },
      interviewSlot: { findFirst: async () => ({ endTime: at('01:00') }) },
    };
  });

  it('writes to everyone when the event ends, and only to people missing votes before closing', async () => {
    expect(await sendDueVoteReminders(at('01:02'), client)).toBe(2);
    send.mockClear();
    voting.endReminderSentAt = at('01:02');
    expect(await sendDueVoteReminders(at('05:10'), client)).toBe(1);
    expect(send).toHaveBeenCalledWith('a@x', 'A', expect.objectContaining({ missing: 2, url: 'https://ats.test/coffee-chat-voting?view=review' }));
  });

  it('sends nothing when another server claimed the batch', async () => {
    claimed = 0;
    expect(await sendDueVoteReminders(at('01:02'), client)).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('sends one email, not two, when both fall due together', async () => {
    voting.closesAt = at('01:30');
    await sendDueVoteReminders(at('01:02'), client);
    expect(send).toHaveBeenCalledTimes(2);
    expect(client.coffeeChatVoting.updateMany).toHaveBeenCalledTimes(2);
  });
});
