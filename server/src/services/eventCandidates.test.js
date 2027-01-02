// Who a Google Form check-in or RSVP belongs to: UID, then email, then a new
// candidate - each compared with applications as well as candidate records.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../prismaClient.js', () => ({
  default: {
    candidate: { findUnique: vi.fn(), findFirst: vi.fn(), create: vi.fn() },
    application: { findMany: vi.fn() }
  }
}));

const prisma = (await import('../prismaClient.js')).default;
const { findOrCreateEventCandidate } = await import('./eventCandidates.js');
const { createDynamicEventMapping } = await import('../utils/eventDataMapper.js');

const same = (a, b) => a.toLowerCase() === b.toLowerCase();
let candidates;
let applications;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  candidates = [
    { id: 'ana', studentId: '111111111', email: 'Ana@ucla.edu' },
    { id: 'ben', studentId: '222222222', email: 'ben@gmail.com' }
  ];
  applications = [];
  prisma.candidate.findUnique.mockImplementation(async ({ where }) =>
    candidates.find((c) => (where.id ? c.id === where.id : c.studentId === where.studentId)) ?? null);
  prisma.candidate.findFirst.mockImplementation(async ({ where }) =>
    candidates.find((c) => same(c.email, where.email.equals)) ?? null);
  prisma.candidate.create.mockImplementation(async ({ data }) => ({ id: 'new', ...data }));
  prisma.application.findMany.mockImplementation(async ({ where }) => {
    const hits = applications.filter((a) =>
      (where.studentId ? a.studentId === where.studentId : same(a.email, where.email.equals)));
    return [...new Set(hits.map((a) => a.candidateId))].map((candidateId) => ({ candidateId }));
  });
});

const find = (response) => findOrCreateEventCandidate({ firstName: 'Sam', lastName: 'Lee', ...response });

describe('findOrCreateEventCandidate', () => {
  it('takes the UID over an email belonging to someone else', async () => {
    expect((await find({ studentId: '111111111', email: 'ben@gmail.com' })).id).toBe('ana');
  });

  it('finds the UID on an application when no candidate carries it', async () => {
    applications = [{ studentId: '333333333', email: 'x@y.com', candidateId: 'ben' }];
    expect((await find({ studentId: '333333333', email: 'ana@ucla.edu' })).id).toBe('ben');
  });

  it('falls back to the email, in any case and either UCLA spelling', async () => {
    expect((await find({ studentId: '999999999', email: 'ANA@g.ucla.edu' })).id).toBe('ana');
    expect((await find({ email: 'ben@gmail.com' })).id).toBe('ben');
  });

  it('finds the email on an application', async () => {
    applications = [{ studentId: '222222222', email: 'ben.school@ucla.edu', candidateId: 'ben' }];
    expect((await find({ email: 'ben.school@ucla.edu' })).id).toBe('ben');
  });

  it('does not pick between applications of two candidates', async () => {
    applications = [
      { studentId: '333333333', email: 'a@b.com', candidateId: 'ana' },
      { studentId: '333333333', email: 'c@d.com', candidateId: 'ben' }
    ];
    expect((await find({ studentId: '333333333', email: 'ben@gmail.com' })).id).toBe('ben');
  });

  it('creates a candidate when neither is known', async () => {
    await find({ studentId: '999999999', email: 'new@ucla.edu' });
    expect(prisma.candidate.create).toHaveBeenCalledWith({
      data: { studentId: '999999999', email: 'new@ucla.edu', firstName: 'Sam', lastName: 'Lee' }
    });
  });

  it('creates nothing without a UID, email or name', async () => {
    expect(await find({ email: 'new@ucla.edu' })).toBeNull();
    expect(await find({ studentId: '999999999' })).toBeNull();
    expect(await find({ studentId: '999999999', email: 'new@ucla.edu', firstName: undefined })).toBeNull();
    expect(prisma.candidate.create).not.toHaveBeenCalled();
  });
});

it('reads a UID typed with spaces or dashes', () => {
  const uid = (value) => createDynamicEventMapping(
    { responseId: 'r', answers: { q: { textAnswers: { answers: [{ value }] } } } }, 'e', 'attendance'
  ).studentId;
  expect(uid('405 123 456')).toBe('405123456');
  expect(uid('405-123-456')).toBe('405123456');
  expect(uid('310-555-1234')).toBeUndefined();
});
