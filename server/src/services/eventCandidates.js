// Which candidate an event form response (RSVP or check-in) belongs to.
//
//   1. The UID, against candidates and then against applications.
//   2. The email, against candidates and then against applications.
//   3. Neither known: a new candidate, so the attendance is already on their
//      record if they apply later. Form sync finds them again by that UID.
//
// The UID goes first because it is what an application is matched on
// (resolveCandidate in syncResponses.js), and people often type a personal
// address at the door.
import prisma from '../prismaClient.js';
import { emailVariants } from '../utils/mailingListImport.js';

const insensitive = (value) => ({ equals: value, mode: 'insensitive' });

/**
 * The candidate behind the applications matching `where`. An application keeps
 * the UID and address it was submitted with, which need not be the ones on its
 * candidate row. Applications of two different candidates answer nobody: a
 * check-in on the wrong person's record is worse than trying the next step.
 */
async function candidateFromApplications(where) {
  const owners = await prisma.application.findMany({
    where: { ...where, candidateId: { not: null } },
    select: { candidateId: true },
    distinct: ['candidateId'],
    take: 2
  });
  if (owners.length !== 1) return null;
  return prisma.candidate.findUnique({ where: { id: owners[0].candidateId } });
}

async function findByUid(studentId) {
  return await prisma.candidate.findUnique({ where: { studentId } })
    ?? await candidateFromApplications({ studentId });
}

async function findByEmail(email) {
  // x@g.ucla.edu and x@ucla.edu are one inbox. As typed is tried first.
  for (const variant of emailVariants(email)) {
    const candidate = await prisma.candidate.findFirst({
      where: { email: insensitive(variant) },
      orderBy: { createdAt: 'asc' }
    }) ?? await candidateFromApplications({ email: insensitive(variant) });
    if (candidate) return candidate;
  }
  return null;
}

/**
 * The candidate for one response, created if nobody matches. Null when nobody
 * matches and the response lacks what a candidate record requires (UID, email
 * and first name); the caller counts that as an error.
 */
export async function findOrCreateEventCandidate({ studentId, email, firstName, lastName }) {
  const found = (studentId ? await findByUid(studentId) : null)
    ?? (email ? await findByEmail(email) : null);
  if (found) return found;

  if (!studentId || !email || !firstName) return null;

  return prisma.candidate.create({
    data: { studentId, email, firstName, lastName: lastName || '' }
  });
}
