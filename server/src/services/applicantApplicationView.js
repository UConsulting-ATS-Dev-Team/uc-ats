// What an applicant is sent about their own application.
//
// An Application row also holds how the club is judging it: each round's
// decision, reviewer comments, the anonymized resume, the raw form response. An
// applicant's browser gets the fields listed here and nothing else, so a column
// added to the table stays private until someone adds it on purpose.

import prisma from '../prismaClient.js';

export const APPLICANT_FIELDS = Object.freeze([
  'id',
  'status',
  'currentRound',
  'submittedAt',
  'cycleId',
  'cycle',
  'email',
  'firstName',
  'lastName',
  'studentId',
  'phoneNumber',
  'graduationYear',
  'isTransferStudent',
  'priorCollegeYears',
  'cumulativeGpa',
  'majorGpa',
  'major1',
  'major2',
  'gender',
  'isFirstGeneration',
  'talentPoolOptIn',
  'resumeUrl',
  'headshotUrl',
  'coverLetterUrl',
  'shortAnswer',
  'videoUrl',
  // Set by redactLockedApplications on a sealed record.
  'locked',
]);

const pick = (row) =>
  Object.fromEntries(APPLICANT_FIELDS.filter((field) => field in row).map((field) => [field, row[field]]));

/**
 * The same rows, with any result the applicant has not been told about held back.
 *
 * Processing a round on Staging changes `status` and `currentRound` straight
 * away, but the decision email waits for an admin to send it. Until the latest
 * one is sent, the application reads as still under review in the round it was
 * decided in. A row with no decision email keeps its stored values.
 */
export async function withUnsentResultsHidden(applications, client = prisma) {
  if (applications.length === 0) return applications;

  const messages = await client.decisionMessage.findMany({
    where: { applicationId: { in: applications.map((application) => application.id) } },
    orderBy: { createdAt: 'desc' },
    select: { applicationId: true, fromRound: true, status: true },
  });
  const latest = new Map();
  for (const message of messages) {
    if (!latest.has(message.applicationId)) latest.set(message.applicationId, message);
  }

  return applications.map((application) => {
    const message = latest.get(application.id);
    if (!message || message.status === 'SENT') return application;
    return { ...application, status: 'UNDER_REVIEW', currentRound: message.fromRound };
  });
}

/** Rows ready to send to the applicant who owns them. */
export async function toApplicantView(applications, client = prisma) {
  return (await withUnsentResultsHidden(applications, client)).map(pick);
}
