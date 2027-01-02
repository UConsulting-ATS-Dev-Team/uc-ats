// The rules a mistake here would break quietly: who may vote, when, how many
// stars they have, and that nobody sees another member's vote before closing.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../prismaClient.js', () => ({ default: {} }));
vi.mock('../activeCycle.js', () => ({ resolveAdminCycle: vi.fn(async () => ({ id: 'cycle-1' })) }));
const locked = vi.hoisted(() => ({ own: false, sealed: new Set() }));
vi.mock('../../utils/lockedRecords.js', () => ({
  isOwnApplication: vi.fn(async () => locked.own),
  sealedApplicationIds: vi.fn(async () => locked.sealed),
}));

const { assertMayEvaluate, getCandidateVotes, getResults, hideOpenVotes, memberProgress, reopenVoting, saveSettings, saveVote, votingState } = await import('./voting.js');

const NOW = new Date('2027-01-16T03:00:00Z');
const user = { id: 'u1', role: 'MEMBER' };
const settings = (extra = {}) => ({
  cycleId: 'cycle-1', starsPerMember: 2, spots: 16, rounds: 7, closesAt: null, closedAt: null, tags: ['Curious'],
  rubric: [{ key: 'communication', label: 'Communication' }], discussion: {}, remindersEnabled: true, ...extra,
});

let voting; let stars; let signup; let client;
beforeEach(() => {
  voting = settings();
  stars = 0;
  signup = { slot: { interview: { id: 'i1', interviewType: 'COFFEE_CHAT' } } };
  Object.assign(locked, { own: false, sealed: new Set() });
  client = {
    $transaction: (fn) => fn(client),
    $queryRaw: vi.fn(async () => []),
    coffeeChatVoting: {
      findUnique: vi.fn(async () => voting),
      findMany: vi.fn(async () => (voting ? [voting] : [])),
      update: vi.fn(async ({ data }) => ({ ...voting, ...data })),
      upsert: vi.fn(async ({ create, update }) => (voting ? { ...voting, ...update } : settings(create))),
    },
    interview: { findMany: vi.fn(async () => [{ id: 'i1' }]) },
    interviewSlot: { findMany: vi.fn(async () => []) },
    interviewSlotSignup: { findFirst: vi.fn(async () => signup), findMany: vi.fn(async () => []) },
    interviewEvaluation: {
      upsert: vi.fn(async () => ({ id: 'e1' })),
      findUnique: vi.fn(async () => ({ decision: 'YES', notes: null, rubricScores: [], coffeeMark: null })),
      findMany: vi.fn(async () => []),
    },
    interviewRubricScore: { upsert: vi.fn(), deleteMany: vi.fn() },
    coffeeChatMark: { count: vi.fn(async () => stars), upsert: vi.fn() },
    resumeScore: { findMany: vi.fn(async () => []) }, coverLetterScore: { findMany: vi.fn(async () => []) }, videoScore: { findMany: vi.fn(async () => []) },
  };
});
const save = (patch) => saveVote({ client, user, applicationId: 'a1', patch, now: NOW });

describe('votingState', () => {
  it('closes by itself once the closing time passes', () => {
    expect(votingState(null, NOW)).toBe('NOT_SET_UP');
    expect(votingState(settings(), NOW)).toBe('OPEN');
    expect(votingState(settings({ closesAt: new Date('2027-01-16T03:00:01Z') }), NOW)).toBe('OPEN');
    expect(votingState(settings({ closesAt: NOW }), NOW)).toBe('CLOSED');
    expect(votingState(settings({ closedAt: NOW }), NOW)).toBe('CLOSED');
  });
});

describe('saveVote', () => {
  it('writes only what the request carries', async () => {
    await save({ vote: 'YES' });
    const { update } = client.interviewEvaluation.upsert.mock.calls[0][0];
    expect(update).toMatchObject({ decision: 'YES' });
    expect(update).not.toHaveProperty('notes');
    expect(client.coffeeChatMark.upsert).not.toHaveBeenCalled();
  });

  it('refuses once voting is closed', async () => {
    voting = settings({ closedAt: NOW });
    await expect(save({ vote: 'YES' })).rejects.toMatchObject({ status: 409, code: 'VOTING_CLOSED' });
    expect(client.interviewEvaluation.upsert).not.toHaveBeenCalled();
  });

  it('refuses someone who is not on that candidate\'s session', async () => {
    signup = null;
    await expect(save({ vote: 'YES' })).rejects.toMatchObject({ status: 403, code: 'NOT_ON_SESSION' });
  });

  it('refuses the member\'s own application and a sealed record', async () => {
    locked.own = true;
    await expect(save({ vote: 'YES' })).rejects.toMatchObject({ code: 'OWN_RECORD' });
    Object.assign(locked, { own: false, sealed: new Set(['a1']) });
    await expect(save({ vote: 'YES' })).rejects.toMatchObject({ code: 'RECORD_LOCKED' });
  });

  it('stops at the star limit, but still lets a star be taken back', async () => {
    stars = 2;
    await expect(save({ starred: true })).rejects.toMatchObject({ status: 409, code: 'NO_STARS_LEFT' });
    await save({ starred: false });
    expect(client.coffeeChatMark.upsert.mock.calls[0][0].update).toEqual({ starred: false });
  });

  it('keeps only the tags and rubric traits that are set up', async () => {
    await save({ tags: ['Curious', 'Made up', 'Curious'], rubric: { communication: 4, invented: 5 } });
    expect(client.coffeeChatMark.upsert.mock.calls[0][0].update).toEqual({ tags: ['Curious'] });
    expect(client.interviewRubricScore.upsert).toHaveBeenCalledTimes(1);
    await expect(save({ rubric: { communication: 6 } })).rejects.toMatchObject({ code: 'INVALID_SCORE' });
  });

  it('refuses a vote that is not one of the four', async () => {
    await expect(save({ vote: 'UNSURE' })).rejects.toMatchObject({ status: 400 });
  });
});

describe('results', () => {
  it('returns no candidates or votes while voting is open', async () => {
    const result = await getResults({ client, now: NOW });
    expect(result.candidates).toBeNull();
    expect(client.interviewSlotSignup.findMany).not.toHaveBeenCalled();
    await expect(getCandidateVotes({ client, user: { id: 'a', role: 'ADMIN' }, applicationId: 'a1', now: NOW })).rejects.toMatchObject({ code: 'VOTING_OPEN' });
  });
});

describe('hideOpenVotes', () => {
  const rows = [
    { id: 1, interviewId: 'i1', evaluatorId: 'u1' }, { id: 2, interviewId: 'i1', evaluatorId: 'u2' }, { id: 3, interviewId: 'other', evaluatorId: 'u2' },
  ];
  const ids = async () => (await hideOpenVotes(rows, 'u1', { client, now: NOW })).map((row) => row.id);

  it('drops other people\'s coffee chat evaluations while voting is open', async () => {
    expect(await ids()).toEqual([1, 3]);
  });

  it('shows everything once voting closes, by hand or by time', async () => {
    voting = settings({ closesAt: NOW });
    expect(await ids()).toEqual([1, 2, 3]);
  });

  it('changes nothing where voting is not set up or its table does not exist yet', async () => {
    voting = null;
    expect(await ids()).toEqual([1, 2, 3]);
    client.coffeeChatVoting.findMany.mockRejectedValue(Object.assign(new Error('no table'), { code: 'P2021' }));
    expect(await ids()).toEqual([1, 2, 3]);
  });
});

describe('assertMayEvaluate', () => {
  const check = (interviewType = 'COFFEE_CHAT') =>
    assertMayEvaluate({ id: 'i1', interviewType, cycleId: 'cycle-1' }, 'a1', 'u1', { client, now: NOW });

  it('stops the older evaluation pages changing a coffee chat vote after closing', async () => {
    await expect(check()).resolves.toBeUndefined();
    voting = settings({ closedAt: NOW });
    await expect(check()).rejects.toMatchObject({ status: 409, code: 'VOTING_CLOSED' });
  });

  it('stops a member who is not on the candidate\'s session', async () => {
    signup = null;
    await expect(check()).rejects.toMatchObject({ status: 403, code: 'NOT_ON_SESSION' });
    expect(client.interviewSlotSignup.findFirst.mock.calls[0][0].where).toEqual({
      applicationId: 'a1', status: 'CONFIRMED', slot: { interviewId: 'i1', assignments: { some: { userId: 'u1', removedAt: null } } },
    });
  });

  it('leaves other rounds, and coffee chats without voting set up, alone', async () => {
    signup = null;
    await expect(check('FINAL_ROUND')).resolves.toBeUndefined();
    voting = null;
    await expect(check()).resolves.toBeUndefined();
  });
});

describe('settings', () => {
  it('checks the numbers and keeps a renamed trait\'s key', async () => {
    await expect(saveSettings({ client, user, input: { starsPerMember: -1 }, now: NOW })).rejects.toMatchObject({ status: 400 });
    const saved = await saveSettings({ client, user, input: { rubric: [{ key: 'communication', label: 'Speaking' }, { label: 'Team Fit' }, { label: 'Team fit' }] }, now: NOW });
    expect(saved.rubric.map(({ key, label }) => [key, label])).toEqual([['communication', 'Speaking'], ['team_fit', 'Team Fit'], ['team_fit_2', 'Team fit']]);
  });

  it('keeps what a trait asks, its weight and whether it settles close calls', async () => {
    const full = { key: 'a', label: 'A', weight: 6, ask: 'Why?', low: 'Vague', high: 'Clear', tieBreak: true };
    const saved = await saveSettings({ client, user, input: { rubric: [full, { label: 'B', junk: 1 }] }, now: NOW });
    expect(saved.rubric).toEqual([full, { key: 'b', label: 'B', weight: 1, ask: '', low: '', high: '', tieBreak: false }]);
    for (const weight of [0, 21, 1.5, '6']) {
      await expect(saveSettings({ client, user, input: { rubric: [{ label: 'A', weight }] }, now: NOW })).rejects.toMatchObject({ status: 400 });
    }
  });

  it('gives a new closing time its own last reminder', async () => {
    await saveSettings({ client, user, input: { closesAt: '2027-01-17T06:00:00Z' }, now: NOW });
    expect(client.coffeeChatVoting.upsert.mock.calls[0][0].update).toMatchObject({ finalReminderSentAt: null });
  });

  it('drops a closing time that has passed when voting is reopened', async () => {
    voting = settings({ closedAt: NOW, closesAt: new Date('2027-01-16T01:00:00Z') });
    expect(await reopenVoting({ client, user, now: NOW })).toMatchObject({ state: 'OPEN', closesAt: null });
  });
});

describe('memberProgress', () => {
  const person = (id, groupLabel) => ({ groupLabel, application: { id } });
  const slot = {
    signups: [person('a', '1A'), person('b', '1B'), person('c', '2A'), person('noShow', null)],
    assignments: [{ userId: 'u1', coffeeTable: { tableNumber: 1 } }, { userId: 'u2', coffeeTable: null }],
  };
  it('counts who comes to the table, leaving out anyone taken out of a pair', () => {
    const votes = new Map([['a', { vote: 'YES' }], ['b', { vote: null }]]);
    expect(memberProgress({ slots: [slot], rounds: 7, userId: 'u1', votes })).toEqual({ met: 3, missing: 2 });
    expect(memberProgress({ slots: [slot], rounds: 7, userId: 'u2', votes })).toEqual({ met: 0, missing: 0 });
  });
});
