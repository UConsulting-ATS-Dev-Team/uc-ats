// Which applications an applicant account may open: only those sent from the
// address it has confirmed.
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import applicationsRoutes from './applications.js';
import prisma from '../prismaClient.js';

vi.mock('../prismaClient.js', () => ({
  default: {
    application: { findUnique: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    user: { findUnique: vi.fn() },
    decisionMessage: { findMany: vi.fn().mockResolvedValue([]) },
  }
}));

// Sealed records are their own suite; here every application is unsealed.
vi.mock('../utils/lockedRecords.js', () => ({
  applicationParamGuard: (req, res, next) => next(),
  redactLockedApplications: async (req, rows) => rows,
}));

const users = {
  applicant: { id: 'user-1', role: 'USER', email: 'applicant@example.com', studentId: '123456789', emailVerifiedAt: new Date('2026-10-01') },
  unconfirmed: { id: 'user-2', role: 'USER', email: 'applicant@example.com', studentId: '123456789', emailVerifiedAt: null },
  typedTheirId: { id: 'user-3', role: 'USER', email: 'else@example.com', studentId: '123456789', emailVerifiedAt: new Date('2026-10-01') },
};

const application = {
  id: 'app-1',
  email: 'applicant@example.com',
  studentId: '123456789',
  candidateId: 'cand-1',
  candidate: { id: 'cand-1', studentId: '123456789', email: 'applicant@example.com' },
  comments: [{ id: 'c-1', content: 'reviewer note' }],
};

let server;
let port;

beforeAll(async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
  const app = express();
  app.use('/api/applications', applicationsRoutes);
  server = app.listen(0);
  await new Promise((resolve) => server.on('listening', resolve));
  port = server.address().port;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
  vi.clearAllMocks();
  prisma.user.findUnique.mockImplementation(({ where: { id } }) =>
    Object.values(users).find((u) => u.id === id) ?? null);
  prisma.application.findUnique.mockResolvedValue(application);
  prisma.application.findMany.mockResolvedValue([]);
});

describe('GET /api/applications/:id', () => {
  const get = (user) =>
    fetch(`http://localhost:${port}/api/applications/app-1`, {
      headers: { Authorization: `Bearer ${jwt.sign({ userId: user.id }, process.env.JWT_SECRET)}` },
    });

  it('serves the applicant from their confirmed address', async () => {
    expect((await get(users.applicant)).status).toBe(200);
  });

  it('asks for a confirmed email before serving an applicant', async () => {
    const res = await get(users.unconfirmed);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('EMAIL_NOT_CONFIRMED');
  });

  it('does not take a matching student ID as proof', async () => {
    expect((await get(users.typedTheirId)).status).toBe(403);
  });
});

describe('GET /api/applications/my-applications', () => {
  const mine = (user) =>
    fetch(`http://localhost:${port}/api/applications/my-applications`, {
      headers: { Authorization: `Bearer ${jwt.sign({ userId: user.id }, process.env.JWT_SECRET)}` },
    });

  it('looks applications up by the confirmed email', async () => {
    prisma.application.findMany.mockResolvedValue([{ id: 'app-1', status: 'SUBMITTED' }]);
    const res = await mine(users.applicant);
    expect(res.status).toBe(200);
    expect(await res.json()).toHaveLength(1);
    expect(prisma.application.findMany.mock.calls[0][0].where).toEqual({
      OR: [{ email: { equals: 'applicant@example.com', mode: 'insensitive' } }],
    });
  });

  it('asks for confirmation first', async () => {
    const res = await mine(users.unconfirmed);
    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe('EMAIL_NOT_CONFIRMED');
    expect(prisma.application.findMany).not.toHaveBeenCalled();
  });

  it('says to ask for a link when the application came from another address', async () => {
    prisma.application.findFirst.mockResolvedValue({ id: 'app-1' });
    const res = await mine(users.typedTheirId);
    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.code).toBe('APPLICATION_EMAIL_MISMATCH');
    expect(JSON.stringify(body)).not.toContain('applicant@example.com');
  });

  it('answers an empty list for someone who has not applied', async () => {
    prisma.application.findFirst.mockResolvedValue(null);
    const res = await mine(users.applicant);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });
});
