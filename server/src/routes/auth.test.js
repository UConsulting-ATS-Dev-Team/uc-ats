import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import prisma from '../prismaClient.js';
import { sendPasswordResetConfirmationEmail, sendPasswordResetEmail } from '../services/emailNotifications.js';
import authRoutes from './auth.js';
import { SIGN_IN_LIMITS, resetSignInLimiter } from '../services/signInLimiter.js';
import bcrypt from 'bcryptjs';

vi.mock('../prismaClient.js', () => ({
  default: {
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      create: vi.fn(),
    }
  }
}));

vi.mock('../services/emailNotifications.js', () => ({
  sendPasswordResetEmail: vi.fn().mockResolvedValue({ success: true }),
  sendPasswordResetConfirmationEmail: vi.fn().mockResolvedValue({ success: true }),
  sendEmailVerification: vi.fn().mockResolvedValue({ success: true }),
  sendWelcomeEmail: vi.fn().mockResolvedValue({ success: true })
}));

describe('auth routes', () => {
  let app;
  let server;
  let port;

  beforeAll(async () => {
    app = express();
    app.use(express.json());
    app.use('/api/auth', authRoutes);
    server = app.listen(0);
    await new Promise((resolve) => server.on('listening', resolve));
    port = server.address().port;
  });

  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    vi.clearAllMocks();
    resetSignInLimiter();
  });

  async function postResetPassword(body) {
    return fetch(`http://localhost:${port}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  }

  describe('POST /api/auth/reset-password', () => {
    it('updates the password and sends a confirmation email to the account email', async () => {
      const user = {
        id: 'user-1',
        email: 'user@example.com',
        fullName: 'Test User',
      };
      prisma.user.findFirst.mockResolvedValue(user);
      prisma.user.update.mockResolvedValue({ ...user, password: 'hashed' });

      const res = await postResetPassword({ token: 'valid-token', newPassword: 'newpass123' });

      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.message).toBe('Password reset successful');

      expect(prisma.user.update).toHaveBeenCalledOnce();
      expect(prisma.user.update).toHaveBeenCalledWith(expect.objectContaining({
        where: { id: 'user-1' },
        data: expect.objectContaining({
          resetToken: null,
          resetTokenExpiry: null,
        })
      }));

      expect(sendPasswordResetConfirmationEmail).toHaveBeenCalledOnce();
      expect(sendPasswordResetConfirmationEmail).toHaveBeenCalledWith('user@example.com', 'Test User');
    });

    it('does not expose tokens or passwords in the confirmation email call', async () => {
      const user = {
        id: 'user-1',
        email: 'user@example.com',
        fullName: 'Test User',
      };
      prisma.user.findFirst.mockResolvedValue(user);
      prisma.user.update.mockResolvedValue(user);

      await postResetPassword({ token: 'valid-token', newPassword: 'newpass123' });

      const [confirmationEmail, confirmationName] = sendPasswordResetConfirmationEmail.mock.calls[0];
      expect(confirmationEmail).toBe('user@example.com');
      expect(confirmationName).toBe('Test User');
      expect(JSON.stringify(sendPasswordResetConfirmationEmail.mock.calls)).not.toContain('valid-token');
      expect(JSON.stringify(sendPasswordResetConfirmationEmail.mock.calls)).not.toContain('newpass123');
    });

    it('returns 400 and does not send confirmation for an invalid or expired token', async () => {
      prisma.user.findFirst.mockResolvedValue(null);

      const res = await postResetPassword({ token: 'bad-token', newPassword: 'newpass123' });

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatch(/Invalid or expired token/i);
      expect(prisma.user.update).not.toHaveBeenCalled();
      expect(sendPasswordResetConfirmationEmail).not.toHaveBeenCalled();
    });

    it('returns 400 when the token or new password is missing', async () => {
      const res = await postResetPassword({ token: 'only-token' });

      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.error).toMatch(/Missing token or new password/i);
      expect(prisma.user.findFirst).not.toHaveBeenCalled();
    });

    it('keeps the successful password change even if confirmation delivery fails', async () => {
      const user = {
        id: 'user-2',
        email: 'user2@example.com',
        fullName: 'User Two',
      };
      prisma.user.findFirst.mockResolvedValue(user);
      prisma.user.update.mockResolvedValue(user);
      sendPasswordResetConfirmationEmail.mockResolvedValue({ success: false, error: 'SES failure' });

      const res = await postResetPassword({ token: 'valid-token', newPassword: 'newpass123' });

      expect(res.status).toBe(200);
      expect(prisma.user.update).toHaveBeenCalledOnce();
      expect(sendPasswordResetConfirmationEmail).toHaveBeenCalledOnce();
    });

    it('skips confirmation when the account has no email address', async () => {
      const user = {
        id: 'user-3',
        email: null,
        fullName: 'User Three',
      };
      prisma.user.findFirst.mockResolvedValue(user);
      prisma.user.update.mockResolvedValue(user);

      const res = await postResetPassword({ token: 'valid-token', newPassword: 'newpass123' });

      expect(res.status).toBe(200);
      expect(sendPasswordResetConfirmationEmail).not.toHaveBeenCalled();
    });
  });

  const post = (path, body, headers = {}) =>
    fetch(`http://localhost:${port}/api/auth${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body)
    });

  describe('password length', () => {
    const signup = {
      email: 'new@example.com', password: 'ninechars', fullName: 'New Person',
      graduationClass: '2029', studentId: '405123456'
    };

    it('refuses a short password at sign-up', async () => {
      const res = await post('/register', signup);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/at least 10 characters/i);
      expect(prisma.user.create).not.toHaveBeenCalled();
    });

    it('refuses a short password on reset without using up the link', async () => {
      const res = await postResetPassword({ token: 'valid-token', newPassword: 'ninechars' });
      expect(res.status).toBe(400);
      expect(prisma.user.update).not.toHaveBeenCalled();
    });
  });

  describe('POST /api/auth/login limits', () => {
    const email = 'bruin@example.com';
    const from = (place) => ({ 'X-Forwarded-For': place });
    const guess = (place = '203.0.113.1') => post('/login', { email, password: 'wrong' }, from(place));

    it('answers 429 after too many attempts, including a burst sent at once', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      const statuses = (await Promise.all(Array.from({ length: 30 }, () => guess()))).map((r) => r.status);
      expect(statuses.filter((s) => s === 401)).toHaveLength(SIGN_IN_LIMITS.perPlace);
      expect(statuses.filter((s) => s === 429)).toHaveLength(30 - SIGN_IN_LIMITS.perPlace);

      const res = await guess();
      expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
      expect((await res.json()).code).toBe('TOO_MANY_ATTEMPTS');
    });

    it('still lets the owner in from somewhere else, with an old short password', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      for (let i = 0; i <= SIGN_IN_LIMITS.perPlace; i += 1) await guess();
      prisma.user.findFirst.mockResolvedValue({
        id: 'u-1', email, role: 'MEMBER', isActive: true, password: await bcrypt.hash('short', 4)
      });
      const res = await post('/login', { email, password: 'short' }, from('198.51.100.7'));
      expect(res.status).toBe(200);
    });

    it('lets the person back in after they reset their password', async () => {
      prisma.user.findFirst.mockResolvedValue(null);
      for (let i = 0; i <= SIGN_IN_LIMITS.perPlace; i += 1) await guess();
      expect((await guess()).status).toBe(429);
      prisma.user.findFirst.mockResolvedValue({ id: 'u-1', email, fullName: 'B' });
      expect((await postResetPassword({ token: 't', newPassword: 'newpass123' })).status).toBe(200);
      prisma.user.findFirst.mockResolvedValue(null);
      expect((await guess()).status).toBe(401);
    });
  });

  describe('POST /api/auth/forgot-password', () => {
    const user = { id: 'u-1', email: 'bruin@example.com', role: 'USER', isActive: true };
    const expiryAfter = (ms) => new Date(Date.now() + 30 * 60 * 1000 - ms);

    it('does not send a second email within a minute, and answers the same', async () => {
      prisma.user.findFirst.mockResolvedValue({ ...user, resetToken: 'live', resetTokenExpiry: expiryAfter(5_000) });
      const again = await (await post('/forgot-password', { email: user.email })).json();
      expect(sendPasswordResetEmail).not.toHaveBeenCalled();
      prisma.user.findFirst.mockResolvedValue({ ...user, resetToken: 'live', resetTokenExpiry: expiryAfter(61_000) });
      const later = await (await post('/forgot-password', { email: user.email })).json();
      expect(sendPasswordResetEmail).toHaveBeenCalledOnce();
      expect(again).toEqual(later);
    });

    it('is not held up by a longer-lived invitation link', async () => {
      prisma.user.findFirst.mockResolvedValue({
        ...user, resetToken: 'invite', resetTokenExpiry: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
      });
      await post('/forgot-password', { email: user.email });
      expect(sendPasswordResetEmail).toHaveBeenCalledOnce();
    });
  });
});
