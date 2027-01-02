import { describe, it, expect, vi } from 'vitest';
import {
  canOpenAsOwner,
  hasApplicationUnderAnotherEmail,
  isOwnedBy,
  needsEmailConfirmation,
  ownApplicationWhere,
} from './applicationOwnership.js';

const confirmed = new Date('2026-10-01');
const application = {
  email: 'Bruin@g.ucla.edu',
  studentId: '405123456',
  candidate: { email: 'typed@example.com', studentId: '405123456' },
};
const applicant = (over) => ({ role: 'USER', email: 'bruin@g.ucla.edu', emailVerifiedAt: confirmed, ...over });

describe('canOpenAsOwner', () => {
  it('opens for the confirmed address, ignoring case', () => {
    expect(canOpenAsOwner(application, applicant())).toBe(true);
  });

  it('treats the two UCLA spellings as one inbox', () => {
    expect(canOpenAsOwner(application, applicant({ email: 'bruin@ucla.edu' }))).toBe(true);
  });

  it('stays shut until the address is confirmed', () => {
    expect(canOpenAsOwner(application, applicant({ emailVerifiedAt: null }))).toBe(false);
  });

  it('does not count a matching student ID', () => {
    expect(canOpenAsOwner(application, applicant({ email: 'x@example.com', studentId: '405123456' }))).toBe(false);
  });

  it('counts a student ID that was proved, from any confirmed address', () => {
    const proved = { email: 'x@example.com', studentId: '405123456', claimedStudentId: '405123456' };
    expect(canOpenAsOwner(application, applicant(proved))).toBe(true);
    expect(canOpenAsOwner(application, applicant({ ...proved, claimedStudentId: '405999999' }))).toBe(false);
    expect(canOpenAsOwner({ ...application, studentId: '405999999' }, applicant(proved))).toBe(false);
    expect(ownApplicationWhere(applicant(proved)).OR).toContainEqual({ studentId: '405123456' });
  });

  it("does not count the linked candidate's address, which sign-up fills in as typed", () => {
    expect(canOpenAsOwner(application, applicant({ email: 'typed@example.com' }))).toBe(false);
  });

  it('never matches two missing addresses', () => {
    expect(canOpenAsOwner({ email: null }, applicant({ email: null }))).toBe(false);
  });

  it('leaves staff matched as before', () => {
    expect(canOpenAsOwner(application, { role: 'MEMBER', studentId: '405123456' })).toBe(true);
    expect(canOpenAsOwner(application, { role: 'MEMBER', email: 'other@example.com' })).toBe(false);
  });
});

describe('isOwnedBy', () => {
  it('still counts an unconfirmed match, so staff cannot dodge a conflict check', () => {
    expect(isOwnedBy(application, { role: 'MEMBER', studentId: '405123456' })).toBe(true);
    expect(isOwnedBy(application, applicant({ emailVerifiedAt: null }))).toBe(true);
  });
});

describe('ownApplicationWhere', () => {
  it('asks for both UCLA spellings of a confirmed address and nothing else', () => {
    expect(ownApplicationWhere(applicant({ studentId: '405123456' }))).toEqual({
      OR: [
        { email: { equals: 'bruin@g.ucla.edu', mode: 'insensitive' } },
        { email: { equals: 'bruin@ucla.edu', mode: 'insensitive' } },
      ],
    });
  });

  it('is null, meaning do not query, when nothing is proven', () => {
    expect(ownApplicationWhere(null)).toBeNull();
    expect(ownApplicationWhere(applicant({ emailVerifiedAt: null }))).toBeNull();
    expect(ownApplicationWhere({ role: 'MEMBER' })).toBeNull();
  });
});

describe('needsEmailConfirmation', () => {
  it('is only ever asked of applicants', () => {
    expect(needsEmailConfirmation(applicant({ emailVerifiedAt: null }))).toBe(true);
    expect(needsEmailConfirmation(applicant())).toBe(false);
    expect(needsEmailConfirmation({ role: 'ADMIN' })).toBe(false);
    expect(needsEmailConfirmation({ role: 'MEMBER' })).toBe(false);
  });
});

describe('hasApplicationUnderAnotherEmail', () => {
  it('does not query for an account with no student ID', async () => {
    const client = { application: { findFirst: vi.fn() } };
    expect(await hasApplicationUnderAnotherEmail(client, applicant())).toBe(false);
    expect(client.application.findFirst).not.toHaveBeenCalled();
  });
});
