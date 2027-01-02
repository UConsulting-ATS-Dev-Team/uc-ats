// Who owns an application, and who is staff.
//
// Two different questions are answered here, and they need opposite caution:
//
//   isOwnedBy        "could this be their own record?" - used to REFUSE staff
//                    who would be acting on themselves. Loose on purpose.
//   canOpenAsOwner   "have they shown it is theirs?" - used to GRANT access.
//                    Strict on purpose. Anything that shows or changes an
//                    application for its applicant uses this one.
//
// Applications arrive from the Google Form before the applicant has an account,
// so there is no foreign key from Application to User to lean on. Ownership is
// therefore matched on the two identifiers the form collects: student ID and
// email, either directly on the Application row or on the Candidate it was
// linked to during sync.
//
// This lives here rather than in a route because more than one candidate
// self-service endpoint depends on it (resume replacement, applicant info), and
// the whole point is that they agree on the answer.

import { emailIdentityKey, emailVariants } from './mailingListImport.js';

const insensitive = (email) => ({ equals: email, mode: 'insensitive' });

/**
 * Whether this might be the user's own application. Matches on what the account
 * says about itself, confirmed or not, so it must never be used to let someone in.
 */
export function isOwnedBy(application, user) {
  if (!user) return false;

  const emails = [application.email, application.candidate?.email]
    .filter(Boolean)
    .map((value) => value.toLowerCase());
  if (user.email && emails.includes(user.email.toLowerCase())) return true;

  const studentIds = [application.studentId, application.candidate?.studentId]
    .filter(Boolean)
    .map(String);
  if (user.studentId && studentIds.includes(String(user.studentId))) return true;

  return false;
}

export const isStaff = (user) => user?.role === 'ADMIN' || user?.role === 'MEMBER';

export const APPLICATION_EMAIL_MISMATCH_BODY = Object.freeze({
  error:
    'We found an application with your student ID, but it was sent from a different email address. Email uconsultingla@gmail.com and we will link it to this account.',
  code: 'APPLICATION_EMAIL_MISMATCH',
});

export const EMAIL_NOT_CONFIRMED_BODY = Object.freeze({
  error: 'Confirm your email address to see your application. Use the link we emailed you, or ask for a new one.',
  code: 'EMAIL_NOT_CONFIRMED',
});

/**
 * Whether this account still has to confirm its email before it can be treated
 * as an applicant. Staff accounts are created by an admin or with the member
 * registration token and are never sent a confirmation link.
 */
export const needsEmailConfirmation = (user) => !isStaff(user) && !user?.emailVerifiedAt;

/**
 * Whether this account's student ID was proved rather than typed: it entered the
 * code emailed to the address on the application, or an admin linked it.
 * linkTalentAccountToUid records that by keeping the ID in claimedStudentId too;
 * sign-up only ever fills in studentId.
 */
export const hasProvenStudentId = (user) =>
  Boolean(user?.studentId) && user.claimedStudentId === user.studentId;

/**
 * Whether to let this user open or change the application as its applicant.
 *
 * An applicant has to have confirmed the address the application was sent from,
 * or proved the student ID on it (hasProvenStudentId). A student ID that was only
 * typed at sign-up does not count: nothing checks it.
 * Neither does the linked Candidate's address, because sign-up creates that row
 * from what was typed. x@ucla.edu and x@g.ucla.edu are one inbox, so confirming
 * either is enough.
 *
 * Someone who applied from a different address needs an admin to correct the
 * email on the application or on the account.
 */
export function canOpenAsOwner(application, user) {
  if (!user || !application) return false;
  if (isStaff(user)) return isOwnedBy(application, user);
  if (needsEmailConfirmation(user)) return false;
  if (hasProvenStudentId(user) && String(application.studentId) === user.studentId) return true;
  if (!user.email || !application.email) return false;
  return emailIdentityKey(application.email) === emailIdentityKey(user.email);
}

/**
 * canOpenAsOwner as a Prisma `where`, for queries.
 *
 * Returns null when the account may open nothing. An empty OR would match no
 * rows but a missing one matches every row, so callers must treat null as "do
 * not query" rather than passing it through.
 */
export function ownApplicationWhere(user) {
  if (!user) return null;
  if (isStaff(user)) {
    const or = [];
    if (user.studentId) {
      or.push({ studentId: String(user.studentId) }, { candidate: { studentId: String(user.studentId) } });
    }
    if (user.email) {
      or.push({ email: insensitive(user.email) }, { candidate: { email: insensitive(user.email) } });
    }
    return or.length ? { OR: or } : null;
  }
  if (needsEmailConfirmation(user) || !user.email) return null;
  const or = emailVariants(user.email).map((email) => ({ email: insensitive(email) }));
  if (hasProvenStudentId(user)) or.push({ studentId: user.studentId });
  return { OR: or };
}

/**
 * Asked once ownApplicationWhere has found nothing for a confirmed account.
 *
 * Whether an application carries this account's student ID but came from another
 * address. Lets a page say "ask us to link it" instead of "you have not applied",
 * which would invite a second application. Never grounds for showing it.
 */
export async function hasApplicationUnderAnotherEmail(client, user, cycleId) {
  if (!user?.studentId) return false;
  const match = await client.application.findFirst({
    where: { studentId: String(user.studentId), ...(cycleId ? { cycleId } : {}) },
    select: { id: true },
  });
  return Boolean(match);
}

export class AmbiguousApplicationError extends Error {
  constructor(count) {
    super('More than one application matches this account');
    this.name = 'AmbiguousApplicationError';
    this.status = 409;
    this.count = count;
  }
}

/**
 * This user's application in one cycle, for candidate self-service.
 *
 * Throws AmbiguousApplicationError when more than one matches, and that is the
 * point. Signup creates its own Candidate row, so an applicant who signed up with
 * a different address than they applied with ends up with two candidate rows and
 * can match twice (the bug documented in routes/candidateOnboarding.js). Picking
 * the first would book an interview slot against the wrong application, silently,
 * and nobody would find out until the candidate arrived and was not on the list.
 * A 409 telling them to contact recruitment is a far better failure.
 */
export async function findOwnApplication(client, user, cycleId) {
  const owned = ownApplicationWhere(user);
  if (!owned) return null;

  const applications = await client.application.findMany({
    where: { ...owned, ...(cycleId ? { cycleId } : {}) },
    // email and name come along because callers that book something also have
    // to tell the candidate about it. Leaving them out produced a booking that
    // succeeded and then failed while queueing its own confirmation.
    select: {
      id: true,
      cycleId: true,
      currentRound: true,
      status: true,
      candidateId: true,
      email: true,
      firstName: true,
      lastName: true
    },
    take: 2
  });

  if (applications.length === 0) return null;
  if (applications.length > 1) throw new AmbiguousApplicationError(applications.length);
  return applications[0];
}
