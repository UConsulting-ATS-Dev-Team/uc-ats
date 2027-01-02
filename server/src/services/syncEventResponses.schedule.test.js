// The scheduled event form sync: which events it reads, and what repeating it
// every five minutes must not do.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const table = () => ({ findMany: vi.fn(), findUnique: vi.fn(), create: vi.fn(), upsert: vi.fn() });
vi.mock('../prismaClient.js', () => ({
  default: {
    events: { findMany: vi.fn(), findUnique: vi.fn() },
    user: { findUnique: vi.fn(), findFirst: vi.fn() },
    eventRsvp: table(),
    eventAttendance: table(),
    memberEventRsvp: table(),
    memberEventAttendance: table()
  }
}));
vi.mock('./google/forms.js', () => ({ getResponses: vi.fn(), getFormQuestions: vi.fn(async () => []) }));
vi.mock('./emailNotifications.js', () => ({
  sendRSVPConfirmation: vi.fn(), sendAttendanceConfirmation: vi.fn(), formatEventDate: vi.fn()
}));
vi.mock('./eventEmailSettings.js', () => ({ sendSignupConfirmations: vi.fn(async () => false) }));
vi.mock('./eventCandidates.js', () => ({ findOrCreateEventCandidate: vi.fn() }));

const prisma = (await import('../prismaClient.js')).default;
const { getResponses, getFormQuestions } = await import('./google/forms.js');
const { findOrCreateEventCandidate } = await import('./eventCandidates.js');
const { runScheduledEventSync, syncAllEventForms, syncMemberEventAttendance, EVENT_SYNC_GRACE_MS } =
  await import('./syncEventResponses.js');

const form = (id) => `https://docs.google.com/forms/d/${id}/edit`;
const RSVP_ID = 'rsvp-form-id-123456';
const DOOR_ID = 'door-form-id-123456';
const EVENT = { id: 'event-1', eventName: 'Info Session', rsvpForm: form(RSVP_ID), attendanceForm: form(DOOR_ID) };
const response = (responseId) => ({
  responseId,
  createTime: '2026-10-08T18:00:00Z',
  answers: { q1: { textAnswers: { answers: [{ value: '405123456' }] } } }
});

beforeEach(() => {
  vi.resetAllMocks();
  for (const level of ['log', 'warn', 'error']) vi.spyOn(console, level).mockImplementation(() => {});
  prisma.events.findMany.mockResolvedValue([EVENT]);
  prisma.events.findUnique.mockResolvedValue(EVENT);
  for (const name of ['eventRsvp', 'eventAttendance', 'memberEventRsvp', 'memberEventAttendance']) {
    prisma[name].findMany.mockResolvedValue([]);
    prisma[name].findUnique.mockResolvedValue(null);
  }
  findOrCreateEventCandidate.mockResolvedValue({ id: 'cand-1', firstName: 'Jordan' });
  getResponses.mockResolvedValue([]);
});

describe('runScheduledEventSync', () => {
  it('leaves out events that ended more than the grace period ago', async () => {
    const now = new Date('2026-10-10T00:00:00Z');
    await runScheduledEventSync(now);
    expect(prisma.events.findMany.mock.calls[0][0].where.eventEndDate)
      .toEqual({ gte: new Date(now.getTime() - EVENT_SYNC_GRACE_MS) });
  });

  it('does not overlap a run still going, and runs again after it', async () => {
    let finish;
    prisma.events.findMany.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const first = runScheduledEventSync();
    expect(await runScheduledEventSync()).toBeNull();
    finish([]);
    expect(await first).toEqual([]);
    expect(await runScheduledEventSync()).toHaveLength(1);
  });

  it('survives a database failure and runs next time', async () => {
    prisma.events.findMany.mockRejectedValueOnce(new Error('down'));
    expect(await runScheduledEventSync()).toBeNull();
    expect(await runScheduledEventSync()).toHaveLength(1);
  });
});

describe('syncAllEventForms', () => {
  it('reads every event, however old, when an admin asks', async () => {
    await syncAllEventForms();
    expect(prisma.events.findMany.mock.calls[0][0].where).not.toHaveProperty('eventEndDate');
  });

  it('records check-ins when the RSVP form cannot be read', async () => {
    getResponses.mockImplementation(async (id) => {
      if (id === RSVP_ID) throw new Error('no access');
      return [response('r1')];
    });
    const [result] = await syncAllEventForms();
    expect(result.rsvp).toMatchObject({ errors: 1, error: 'no access' });
    expect(prisma.eventAttendance.create).toHaveBeenCalledTimes(1);
  });

  it('leaves alone a response another event already recorded', async () => {
    getResponses.mockResolvedValue([response('r1')]);
    // Only a lookup by response id, not by this event, finds it.
    const recorded = async ({ where }) => (where.responseId?.in?.includes('r1') ? [{ responseId: 'r1' }] : []);
    prisma.eventRsvp.findMany.mockImplementation(recorded);
    prisma.eventAttendance.findMany.mockImplementation(recorded);
    await syncAllEventForms();
    expect(prisma.eventRsvp.create).not.toHaveBeenCalled();
    expect(prisma.eventAttendance.create).not.toHaveBeenCalled();
  });
});

describe('a member checking in', () => {
  beforeEach(() => {
    prisma.events.findUnique.mockResolvedValue({ ...EVENT, memberAttendanceForm: form(DOOR_ID) });
    prisma.user.findUnique.mockResolvedValue({ id: 'member-1' });
    getResponses.mockResolvedValue([response('second')]);
  });

  it('is not rewritten by their second response', async () => {
    prisma.memberEventAttendance.findUnique.mockResolvedValue({ responseId: 'first' });
    const result = await syncMemberEventAttendance(EVENT.id);
    expect(prisma.memberEventAttendance.upsert).not.toHaveBeenCalled();
    expect(result.skipped).toBe(1);
  });

  it('is recorded the first time', async () => {
    await syncMemberEventAttendance(EVENT.id);
    expect(prisma.memberEventAttendance.upsert).toHaveBeenCalledTimes(1);
  });
});

describe('the form\'s questions', () => {
  beforeEach(() => getResponses.mockResolvedValue([response('r1')]));

  it('tell a new candidate\'s name apart from the other answers', async () => {
    getFormQuestions.mockResolvedValue([{ title: 'Name', questionItem: { question: { questionId: 'n' } } }]);
    const named = response('r1');
    named.answers.n = { textAnswers: { answers: [{ value: 'Alexander Kim' }] } };
    getResponses.mockResolvedValue([named]);
    await syncAllEventForms();
    expect(findOrCreateEventCandidate.mock.calls[0][0])
      .toMatchObject({ studentId: '405123456', firstName: 'Alexander', lastName: 'Kim' });
  });

  it('being unreadable does not stop known candidates being recorded', async () => {
    getFormQuestions.mockRejectedValue(new Error('no access'));
    await syncAllEventForms();
    expect(prisma.eventRsvp.create).toHaveBeenCalledTimes(1);
    expect(prisma.eventAttendance.create).toHaveBeenCalledTimes(1);
  });
});

describe('a member who typed the other UCLA spelling', () => {
  it.each(['memberRsvpUrl', 'memberAttendanceForm'])('is found by email on %s', async (column) => {
    const event = { id: 'event-1', eventName: 'Retreat', [column]: form(DOOR_ID) };
    prisma.events.findMany.mockResolvedValue([event]);
    prisma.events.findUnique.mockResolvedValue(event);
    prisma.user.findFirst.mockImplementation(async ({ where }) =>
      (where.email.equals === 'ana@ucla.edu' ? { id: 'member-1' } : null));
    getResponses.mockResolvedValue([{
      responseId: 'r1',
      createTime: '2026-10-08T18:00:00Z',
      answers: { q1: { textAnswers: { answers: [{ value: 'Ana@g.ucla.edu' }] } } }
    }]);

    const [result] = await syncAllEventForms();

    expect(result[column === 'memberRsvpUrl' ? 'memberRsvp' : 'memberAttendance']).toMatchObject({ processed: 1, errors: 0 });
    const write = column === 'memberRsvpUrl' ? prisma.memberEventRsvp.create : prisma.memberEventAttendance.upsert;
    expect(write).toHaveBeenCalledTimes(1);
  });
});
