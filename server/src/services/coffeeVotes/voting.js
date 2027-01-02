// Coffee chat voting.
//
// Members sit at one table for a whole session while pairs of candidates rotate
// past (rotation.js). They vote on each person, and once voting closes the votes
// become recruitment's ranking (scoring.js).
//
// A vote is an ordinary InterviewEvaluation: `decision` is the vote, `notes` the
// note, and the rubric its InterviewRubricScores. So application detail, merging
// duplicate applications and everything else that reads evaluations already
// understands it. Tags and the star are in CoffeeChatMark beside it.
//
// Until voting closes nobody, admins included, is shown another member's vote.
// The older routes that return coffee chat evaluations filter through
// hideOpenVotes() for that; a new one must too.

import prisma from '../../prismaClient.js';
import { resolveAdminCycle } from '../activeCycle.js';
import { saveInterviewEvaluation } from '../interviewEvaluations.js';
import { loadParticipationPoints } from '../applicationParticipation.js';
import { docAverages, normalizeRow } from '../reviewDelibs/teamStats.js';
import { isOwnApplication, sealedApplicationIds } from '../../utils/lockedRecords.js';
import { buildSchedule, pairsMet, parsePair, tableCount } from './rotation.js';
import { isVote, summarizeVotes } from './scoring.js';

// Placeholders. The real rubric is entered in Settings and never in this file:
// the repository is public and applicants should not read what is scored.
export const DEFAULT_TAGS = Object.freeze(['Curious', 'Good listener', 'Thoughtful', 'Prepared', 'Team player', 'Confident']);
export const DEFAULT_RUBRIC = Object.freeze([
  { key: 'communication', label: 'Communication' },
  { key: 'problem_solving', label: 'Problem solving' },
  { key: 'team_fit', label: 'Team fit' },
]);
const NOTE_MAX = 2000;
const LIMITS = { starsPerMember: [0, 20], spots: [1, 200], rounds: [1, 30] };

const fail = (status, message, code, extra = {}) => Object.assign(new Error(message), { status, code, ...extra });
const isMissingTable = (error) => error?.code === 'P2021';
const nameOf = (person) => `${person.firstName ?? ''} ${person.lastName ?? ''}`.trim();

/** NOT_SET_UP | OPEN | CLOSED. A closing time that has passed closes voting by itself. */
export function votingState(voting, now = new Date()) {
  if (!voting) return 'NOT_SET_UP';
  return voting.closedAt || (voting.closesAt && new Date(voting.closesAt) <= now) ? 'CLOSED' : 'OPEN';
}

/** The cycle's settings, or null: not set up, no cycle, or no table yet. */
export async function loadVoting(client, cycleId) {
  if (!cycleId) return null;
  try {
    return await client.coffeeChatVoting.findUnique({ where: { cycleId } });
  } catch (error) {
    if (isMissingTable(error)) return null;
    throw error;
  }
}

const settingsOf = (voting, now) => ({
  state: votingState(voting, now),
  starsPerMember: voting?.starsPerMember ?? 3,
  spots: voting?.spots ?? 16,
  rounds: voting?.rounds ?? 7,
  closesAt: voting?.closesAt ?? null,
  closedAt: voting?.closedAt ?? null,
  tags: voting ? voting.tags : [...DEFAULT_TAGS],
  rubric: voting ? voting.rubric : [...DEFAULT_RUBRIC],
  remindersEnabled: voting?.remindersEnabled ?? true,
});

// In-person coffee chats. A virtual chat has no tables; its evaluations still
// count towards the results.
const IN_PERSON = { interviewType: 'COFFEE_CHAT', isVirtual: false, status: { not: 'CANCELLED' } };

const APPLICANT_SELECT = {
  id: true, firstName: true, lastName: true, major1: true, graduationYear: true, headshotUrl: true,
};
const SLOT_INCLUDE = {
  interview: { select: { id: true, title: true, interviewType: true, location: true } },
  signups: {
    where: { status: 'CONFIRMED' },
    orderBy: { signedUpAt: 'asc' },
    select: { id: true, groupLabel: true, signedUpAt: true, application: { select: APPLICANT_SELECT } },
  },
  assignments: {
    where: { removedAt: null },
    orderBy: { signedUpAt: 'asc' },
    select: { id: true, userId: true, user: { select: { id: true, fullName: true, email: true } }, coffeeTable: { select: { tableNumber: true } } },
  },
};

const loadSlots = (client, cycleId, where = {}) =>
  client.interviewSlot.findMany({
    where: { interview: { cycleId, ...IN_PERSON }, ...where },
    orderBy: { startTime: 'asc' },
    include: SLOT_INCLUDE,
  });

const slotTitle = (slot) => [slot.interview.title, slot.label].filter(Boolean).join(', ');
const labelsOf = (slot) => slot.signups.map((signup) => signup.groupLabel).filter(Boolean);
const candidateOf = (application) => ({
  applicationId: application.id,
  name: nameOf(application),
  firstName: application.firstName,
  lastName: application.lastName,
  major: application.major1,
  year: application.graduationYear,
  headshotUrl: application.headshotUrl || null,
});

function pairsOf(slot) {
  const pairs = new Map();
  for (const signup of slot.signups) {
    const pair = parsePair(signup.groupLabel);
    if (!pair) continue;
    if (!pairs.has(pair.label)) pairs.set(pair.label, { ...pair, candidates: [] });
    pairs.get(pair.label).candidates.push({ ...candidateOf(signup.application), signupId: signup.id });
  }
  return [...pairs.values()].sort((a, b) => a.number - b.number || a.label.localeCompare(b.label));
}

const unpairedOf = (slot) =>
  slot.signups.filter((signup) => !parsePair(signup.groupLabel)).map((signup) => ({ ...candidateOf(signup.application), signupId: signup.id }));

const EVALUATION_INCLUDE = {
  rubricScores: { select: { category: true, score: true } },
  coffeeMark: { select: { tags: true, starred: true } },
};
const voteOf = (evaluation) => ({
  vote: isVote(evaluation.decision) ? evaluation.decision : null,
  note: evaluation.notes ?? '',
  tags: evaluation.coffeeMark?.tags ?? [],
  starred: evaluation.coffeeMark?.starred ?? false,
  rubric: Object.fromEntries(evaluation.rubricScores.map((row) => [row.category, row.score])),
});

async function requireVoting(client, now) {
  const cycle = await resolveAdminCycle(client);
  const voting = await loadVoting(client, cycle?.id);
  if (!voting) throw fail(409, 'Coffee chat voting is not set up yet', 'NOT_SET_UP');
  return { cycle, voting, state: votingState(voting, now) };
}

// --- Members ---------------------------------------------------------------

const applicationsAtTable = (slot, rounds, table) => {
  if (!table) return [];
  const met = new Set(pairsMet(buildSchedule(labelsOf(slot), rounds), table));
  return slot.signups.filter((signup) => met.has(signup.groupLabel)).map((signup) => signup.application.id);
};

/**
 * What one member still owes: `met` is everyone who reaches their table over a
 * session, `missing` how many of them have no vote.
 */
export function memberProgress({ slots, rounds, userId, votes }) {
  const met = new Set();
  for (const slot of slots) {
    const table = slot.assignments.find((entry) => entry.userId === userId)?.coffeeTable?.tableNumber;
    applicationsAtTable(slot, rounds, table).forEach((id) => met.add(id));
  }
  return { met: met.size, missing: [...met].filter((id) => !isVote(votes.get(id)?.vote)).length };
}

/** Everything the voting page needs: the member's sessions, tables, pairs and own votes. */
export async function getMine({ client = prisma, user, now = new Date() }) {
  const cycle = await resolveAdminCycle(client);
  const voting = await loadVoting(client, cycle?.id);
  const settings = settingsOf(voting, now);
  if (!voting) return { settings, sessions: [], votes: {}, starsLeft: settings.starsPerMember, met: 0, missing: 0 };

  const [slots, evaluations] = await Promise.all([
    loadSlots(client, cycle.id, { assignments: { some: { userId: user.id, removedAt: null } } }),
    client.interviewEvaluation.findMany({
      where: { evaluatorId: user.id, interview: { cycleId: cycle.id, ...IN_PERSON } },
      include: EVALUATION_INCLUDE,
    }),
  ]);
  const votes = new Map(evaluations.map((evaluation) => [evaluation.applicationId, voteOf(evaluation)]));
  const starred = [...votes.values()].filter((entry) => entry.starred).length;

  return {
    settings,
    sessions: slots.map((slot) => ({
      slotId: slot.id,
      title: slotTitle(slot),
      startTime: slot.startTime,
      endTime: slot.endTime,
      location: slot.location ?? slot.interview.location,
      tableNumber: slot.assignments.find((entry) => entry.userId === user.id)?.coffeeTable?.tableNumber ?? null,
      tables: tableCount(labelsOf(slot)),
      schedule: buildSchedule(labelsOf(slot), voting.rounds),
      pairs: pairsOf(slot),
      unpaired: unpairedOf(slot),
    })),
    votes: Object.fromEntries(votes),
    starsLeft: Math.max(0, voting.starsPerMember - starred),
    ...memberProgress({ slots, rounds: voting.rounds, userId: user.id, votes }),
  };
}

/** The dashboard notice: the counts, without the candidates. */
export async function getStatus({ client = prisma, user, now = new Date() }) {
  const { settings, sessions, starsLeft, met, missing } = await getMine({ client, user, now });
  return { state: settings.state, closesAt: settings.closesAt, sessions: sessions.length, starsLeft, met, missing };
}

/** A member says which table they are at. An admin may have set it already; either can change it. */
export async function chooseTable({ client = prisma, user, slotId, tableNumber }) {
  const assignment = await client.interviewSlotAssignment.findFirst({
    where: { slotId, userId: user.id, removedAt: null, slot: { interview: IN_PERSON } },
    select: { id: true },
  });
  if (!assignment) throw fail(403, 'You are not on this coffee chat session', 'NOT_ON_SESSION');
  return setTable({ client, assignmentId: assignment.id, tableNumber });
}

function cleanTags(tags, allowed) {
  if (!Array.isArray(tags)) throw fail(400, 'Tags must be a list');
  return [...new Set(tags)].filter((tag) => allowed.includes(tag));
}

/**
 * Save part or all of one vote: `patch` may carry vote, note, tags, rubric and
 * starred, and only what it carries is written.
 */
export async function saveVote({ client = prisma, user, applicationId, patch = {}, now = new Date() }) {
  if (patch.vote !== undefined && patch.vote !== null && !isVote(patch.vote)) throw fail(400, 'Unknown vote', 'INVALID_VOTE');
  if (patch.note !== undefined && (typeof patch.note !== 'string' || patch.note.length > NOTE_MAX)) {
    throw fail(400, `Notes can be up to ${NOTE_MAX} characters`);
  }
  if (patch.starred !== undefined && typeof patch.starred !== 'boolean') throw fail(400, 'starred must be true or false');

  return client.$transaction(async (tx) => {
    // One member's saves run one at a time, so two quick stars cannot both see
    // one left. The settings row is share-locked so a vote cannot land after
    // Close voting has read the results.
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${`coffee-vote:${user.id}`}))`;
    const { cycle, voting } = await requireVoting(tx, now);
    await tx.$queryRaw`SELECT "cycleId" FROM coffee_chat_voting WHERE "cycleId" = ${cycle.id} FOR SHARE`;
    const current = await loadVoting(tx, cycle.id);
    if (votingState(current, now) !== 'OPEN') throw fail(409, 'Voting has closed', 'VOTING_CLOSED');

    const signup = await tx.interviewSlotSignup.findFirst({
      where: {
        applicationId,
        status: 'CONFIRMED',
        slot: { interview: { cycleId: cycle.id, ...IN_PERSON }, assignments: { some: { userId: user.id, removedAt: null } } },
      },
      select: { slot: { select: { interview: { select: { id: true, interviewType: true } } } } },
    });
    if (!signup) throw fail(403, 'You can vote on candidates in a session you are on', 'NOT_ON_SESSION');
    if (await isOwnApplication(user, applicationId, tx)) throw fail(403, 'You cannot vote on your own application', 'OWN_RECORD');
    if ((await sealedApplicationIds([applicationId], tx)).has(applicationId)) throw fail(423, 'This record is sealed', 'RECORD_LOCKED');

    if (patch.starred) {
      const used = await tx.coffeeChatMark.count({
        where: {
          starred: true,
          evaluation: { evaluatorId: user.id, applicationId: { not: applicationId }, interview: { cycleId: cycle.id, ...IN_PERSON } },
        },
      });
      if (used >= voting.starsPerMember) throw fail(409, 'You have used all of your stars', 'NO_STARS_LEFT');
    }

    const evaluation = await saveInterviewEvaluation(tx, {
      interview: signup.slot.interview,
      applicationId,
      evaluatorId: user.id,
      body: {
        ...(patch.vote !== undefined ? { decision: patch.vote } : {}),
        ...(patch.note !== undefined ? { notes: patch.note } : {}),
      },
    });

    for (const { key } of voting.rubric) {
      const score = patch.rubric?.[key];
      if (score === undefined) continue;
      if (score === null) {
        await tx.interviewRubricScore.deleteMany({ where: { evaluationId: evaluation.id, category: key } });
        continue;
      }
      if (!Number.isInteger(score) || score < 1 || score > 5) throw fail(400, 'Rubric scores go from 1 to 5', 'INVALID_SCORE');
      await tx.interviewRubricScore.upsert({
        where: { evaluationId_category: { evaluationId: evaluation.id, category: key } },
        update: { score },
        create: { evaluationId: evaluation.id, category: key, score },
      });
    }

    if (patch.tags !== undefined || patch.starred !== undefined) {
      const mark = {
        ...(patch.tags !== undefined ? { tags: cleanTags(patch.tags, voting.tags) } : {}),
        ...(patch.starred !== undefined ? { starred: patch.starred } : {}),
      };
      await tx.coffeeChatMark.upsert({
        where: { evaluationId: evaluation.id }, update: mark, create: { evaluationId: evaluation.id, ...mark },
      });
    }

    return voteOf(await tx.interviewEvaluation.findUnique({ where: { id: evaluation.id }, include: EVALUATION_INCLUDE }));
  }, { maxWait: 5_000, timeout: 10_000 });
}

// --- Setup (admins) --------------------------------------------------------

export async function getSetup({ client = prisma, now = new Date() }) {
  const cycle = await resolveAdminCycle(client);
  const voting = await loadVoting(client, cycle?.id);
  const settings = settingsOf(voting, now);
  if (!cycle) return { settings, sessions: [], members: [] };

  const [slots, members] = await Promise.all([
    loadSlots(client, cycle.id),
    client.user.findMany({
      where: { role: { in: ['MEMBER', 'ADMIN'] }, isActive: true },
      orderBy: { fullName: 'asc' },
      select: { id: true, fullName: true },
    }),
  ]);
  return {
    settings,
    members,
    sessions: slots.map((slot) => ({
      slotId: slot.id,
      title: slotTitle(slot),
      startTime: slot.startTime,
      endTime: slot.endTime,
      tables: tableCount(labelsOf(slot)),
      pairs: pairsOf(slot),
      unpaired: unpairedOf(slot),
      members: slot.assignments.map((entry) => ({
        assignmentId: entry.id, userId: entry.userId, name: entry.user.fullName, tableNumber: entry.coffeeTable?.tableNumber ?? null,
      })),
    })),
  };
}

/** Put a member at a table, or take them off one with null. */
export async function setTable({ client = prisma, assignmentId, tableNumber }) {
  if (tableNumber === null) {
    await client.coffeeChatTable.deleteMany({ where: { assignmentId } });
    return { assignmentId, tableNumber: null };
  }
  if (!Number.isInteger(tableNumber) || tableNumber < 1 || tableNumber > 99) throw fail(400, 'Pick a table number');
  const assignment = await client.interviewSlotAssignment.findFirst({
    where: { id: assignmentId, removedAt: null, slot: { interview: IN_PERSON } }, select: { id: true },
  });
  if (!assignment) throw fail(404, 'That member is not on this session', 'NOT_FOUND');
  await client.coffeeChatTable.upsert({
    where: { assignmentId }, update: { tableNumber }, create: { assignmentId, tableNumber },
  });
  return { assignmentId, tableNumber };
}

function cleanSettings(input) {
  const data = {};
  for (const [field, [min, max]] of Object.entries(LIMITS)) {
    if (input[field] === undefined) continue;
    if (!Number.isInteger(input[field]) || input[field] < min || input[field] > max) throw fail(400, `${field} must be from ${min} to ${max}`);
    data[field] = input[field];
  }
  if (input.closesAt !== undefined) {
    const closesAt = input.closesAt === null ? null : new Date(input.closesAt);
    if (closesAt && Number.isNaN(closesAt.getTime())) throw fail(400, 'That closing time is not a date');
    // A new closing time is owed its own last reminder.
    Object.assign(data, { closesAt, finalReminderSentAt: null });
  }
  if (input.remindersEnabled !== undefined) data.remindersEnabled = Boolean(input.remindersEnabled);
  if (input.tags !== undefined) {
    if (!Array.isArray(input.tags)) throw fail(400, 'Tags must be a list');
    data.tags = [...new Set(input.tags.map((tag) => String(tag).trim().slice(0, 40)).filter(Boolean))].slice(0, 20);
  }
  if (input.rubric !== undefined) {
    if (!Array.isArray(input.rubric)) throw fail(400, 'The rubric must be a list');
    const seen = new Set();
    data.rubric = input.rubric.slice(0, 8).map((trait) => {
      const label = String(trait?.label ?? '').trim().slice(0, 60);
      if (!label) throw fail(400, 'Every rubric trait needs a name');
      const weight = trait.weight ?? 1;
      if (!Number.isInteger(weight) || weight < 1 || weight > 20) throw fail(400, 'Rubric weights go from 1 to 20');
      // A renamed trait keeps its key, and so the scores already given to it.
      let key = String(trait.key || label).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'trait';
      while (seen.has(key)) key += '_2';
      seen.add(key);
      const text = (field) => String(trait[field] ?? '').trim().slice(0, 300);
      return { key, label, weight, ask: text('ask'), low: text('low'), high: text('high'), tieBreak: Boolean(trait.tieBreak) };
    });
  }
  return data;
}

/** Change the settings. The first save is what turns voting on for the cycle. */
export async function saveSettings({ client = prisma, user, input, now = new Date() }) {
  const cycle = await resolveAdminCycle(client);
  if (!cycle) throw fail(409, 'There is no active cycle', 'NO_CYCLE');
  const data = { ...cleanSettings(input ?? {}), updatedById: user.id };
  const voting = await client.coffeeChatVoting.upsert({
    where: { cycleId: cycle.id },
    update: data,
    create: { cycleId: cycle.id, tags: [...DEFAULT_TAGS], rubric: [...DEFAULT_RUBRIC], ...data },
  });
  return settingsOf(voting, now);
}

export async function closeVoting({ client = prisma, user, now = new Date() }) {
  const { cycle } = await requireVoting(client, now);
  const voting = await client.coffeeChatVoting.update({ where: { cycleId: cycle.id }, data: { closedAt: now, updatedById: user.id } });
  return settingsOf(voting, now);
}

/** Reopening drops a closing time that has passed, or it would close again at once. */
export async function reopenVoting({ client = prisma, user, now = new Date() }) {
  const { cycle, voting } = await requireVoting(client, now);
  const passed = voting.closesAt && new Date(voting.closesAt) <= now;
  const updated = await client.coffeeChatVoting.update({
    where: { cycleId: cycle.id },
    data: { closedAt: null, updatedById: user.id, ...(passed ? { closesAt: null, finalReminderSentAt: null } : {}) },
  });
  return settingsOf(updated, now);
}

// --- Results ---------------------------------------------------------------

/** Each member on a session and how far through their votes they are. No votes, only counts. */
export async function loadProgress(client, cycleId, voting) {
  const [slots, evaluations] = await Promise.all([
    loadSlots(client, cycleId),
    client.interviewEvaluation.findMany({
      where: { interview: { cycleId, ...IN_PERSON } },
      select: { evaluatorId: true, applicationId: true, decision: true, coffeeMark: { select: { starred: true } } },
    }),
  ]);
  const votesBy = new Map();
  for (const row of evaluations) {
    if (!votesBy.has(row.evaluatorId)) votesBy.set(row.evaluatorId, new Map());
    votesBy.get(row.evaluatorId).set(row.applicationId, { vote: row.decision, starred: row.coffeeMark?.starred });
  }
  const people = new Map(slots.flatMap((slot) => slot.assignments.map((entry) => [entry.userId, entry.user])));
  return [...people.values()].map((person) => {
    const votes = votesBy.get(person.id) ?? new Map();
    const starred = [...votes.values()].filter((entry) => entry.starred).length;
    return {
      userId: person.id,
      name: person.fullName,
      email: person.email,
      starsLeft: Math.max(0, voting.starsPerMember - starred),
      ...memberProgress({ slots, rounds: voting.rounds, userId: person.id, votes }),
    };
  }).sort((a, b) => b.missing - a.missing || a.name.localeCompare(b.name));
}

/** Staging's Resume Review overall for each application: documents plus participation. */
async function loadResumeScores(client, cycleId, applications) {
  const candidateIds = applications.map((application) => application.candidateId).filter(Boolean);
  const graded = (model) => model.findMany({
    where: { cycleId, candidateId: { in: candidateIds } },
    select: { id: true, candidateId: true, overallScore: true, adminScore: true },
  });
  const [resume, coverLetter, video, points] = await Promise.all([
    graded(client.resumeScore),
    graded(client.coverLetterScore),
    graded(client.videoScore),
    loadParticipationPoints({ client, cycleId, candidates: applications }),
  ]);
  const rows = Object.entries({ resume, coverLetter, video }).flatMap(([type, list]) => list.map((row) => normalizeRow(row, type)));
  const documents = new Map();
  docAverages(rows).forEach(({ candidateId, avg }) => documents.set(candidateId, (documents.get(candidateId) ?? 0) + avg));
  return new Map(applications.map(({ id, candidateId }) => [
    id, Number(((documents.get(candidateId) ?? 0) + (points.get(candidateId) ?? 0)).toFixed(1)),
  ]));
}

const RESULT_SELECT = { ...APPLICANT_SELECT, candidateId: true, studentId: true, coffeeChatDecision: true };

/** Everyone with a coffee chat seat or evaluation this cycle, scored. Sealed people are left out. */
async function scoreCandidates(client, cycleId, voting) {
  const interview = { cycleId, interviewType: 'COFFEE_CHAT' };
  const [seats, evaluations] = await Promise.all([
    client.interviewSlotSignup.findMany({
      where: { status: 'CONFIRMED', slot: { interview: { ...interview, status: { not: 'CANCELLED' } } } },
      select: { groupLabel: true, application: { select: RESULT_SELECT } },
    }),
    client.interviewEvaluation.findMany({
      where: { interview },
      include: { ...EVALUATION_INCLUDE, evaluator: { select: { id: true, fullName: true } }, application: { select: RESULT_SELECT } },
    }),
  ]);
  const people = new Map();
  for (const { application, groupLabel } of seats) people.set(application.id, { application, pair: parsePair(groupLabel)?.name ?? null, votes: [] });
  for (const evaluation of evaluations) {
    if (!people.has(evaluation.applicationId)) people.set(evaluation.applicationId, { application: evaluation.application, pair: null, votes: [] });
    people.get(evaluation.applicationId).votes.push({ ...voteOf(evaluation), member: evaluation.evaluator?.fullName ?? 'A member', memberId: evaluation.evaluatorId });
  }
  const sealed = await sealedApplicationIds([...people.keys()], client);
  sealed.forEach((id) => people.delete(id));
  const resume = await loadResumeScores(client, cycleId, [...people.values()].map((entry) => entry.application));
  return [...people.values()].map(({ application, pair, votes }) => ({
    ...candidateOf(application),
    pair,
    decision: application.coffeeChatDecision,
    ...summarizeVotes(votes, { rubric: voting.rubric, resumeScore: resume.get(application.id) ?? 0 }),
    votes,
  }));
}

/**
 * The ranking and deliberation data. While voting is open it is only how far
 * along each member is.
 */
export async function getResults({ client = prisma, now = new Date() }) {
  const { cycle, voting, state } = await requireVoting(client, now);
  const settings = settingsOf(voting, now);
  if (state === 'OPEN') {
    const progress = await loadProgress(client, cycle.id, voting);
    return { settings, progress: progress.map(({ email, ...row }) => row), candidates: null };
  }
  const candidates = await scoreCandidates(client, cycle.id, voting);
  return { settings, discussion: voting.discussion, candidates: candidates.map(({ votes, ...row }) => row) };
}

/** One candidate with every vote. Admins, and members who voted on them, once voting has closed. */
export async function getCandidateVotes({ client = prisma, user, applicationId, now = new Date() }) {
  const { cycle, voting, state } = await requireVoting(client, now);
  if (state === 'OPEN') throw fail(409, 'Votes are hidden until voting closes', 'VOTING_OPEN');
  const candidate = (await scoreCandidates(client, cycle.id, voting)).find((row) => row.applicationId === applicationId);
  if (!candidate) throw fail(404, 'No coffee chat votes for this candidate', 'NOT_FOUND');
  if (user.role !== 'ADMIN' && !candidate.votes.some((entry) => entry.memberId === user.id)) {
    throw fail(403, 'You can see votes for candidates you voted on', 'FORBIDDEN');
  }
  if (await isOwnApplication(user, applicationId, client)) throw fail(403, 'You cannot see votes on your own application', 'OWN_RECORD');
  const { decision, resumeScore, cumulative, ...shared } = candidate;
  return {
    settings: settingsOf(voting, now),
    candidate: user.role === 'ADMIN' ? candidate : shared,
  };
}

/** Put someone on the discuss list, take them off it, or go back to the automatic rule (null). */
export async function setDiscussion({ client = prisma, applicationId, include, now = new Date() }) {
  if (include !== null && typeof include !== 'boolean') throw fail(400, 'include must be true, false or null');
  return client.$transaction(async (tx) => {
    const { cycle } = await requireVoting(tx, now);
    await tx.$queryRaw`SELECT "cycleId" FROM coffee_chat_voting WHERE "cycleId" = ${cycle.id} FOR UPDATE`;
    const application = await tx.application.findFirst({ where: { id: applicationId, cycleId: cycle.id }, select: { id: true } });
    if (!application) throw fail(404, 'Candidate not found', 'NOT_FOUND');
    const discussion = { ...(await loadVoting(tx, cycle.id)).discussion };
    if (include === null) delete discussion[applicationId];
    else discussion[applicationId] = include;
    await tx.coffeeChatVoting.update({ where: { cycleId: cycle.id }, data: { discussion } });
    return { discussion };
  });
}

/**
 * For the older evaluation routes, whose coffee chat evaluations count as votes
 * here. Once voting is set up they follow its rules: nothing changes after it
 * closes, and only somebody on the candidate's session may evaluate them.
 */
export async function assertMayEvaluate(interview, applicationId, userId, { client = prisma, now = new Date() } = {}) {
  if (interview.interviewType !== 'COFFEE_CHAT') return;
  const state = votingState(await loadVoting(client, interview.cycleId), now);
  if (state === 'NOT_SET_UP') return;
  if (state === 'CLOSED') throw fail(409, 'Voting has closed', 'VOTING_CLOSED');
  const signup = await client.interviewSlotSignup.findFirst({
    where: { applicationId, status: 'CONFIRMED', slot: { interviewId: interview.id, assignments: { some: { userId, removedAt: null } } } },
    select: { id: true },
  });
  if (!signup) throw fail(403, 'You can vote on candidates in a session you are on', 'NOT_ON_SESSION');
}

/**
 * Drops other people's coffee chat evaluations while voting on them is open.
 * `evaluations` need interviewId and evaluatorId. Returns the list unchanged
 * wherever voting is not set up.
 */
export async function hideOpenVotes(evaluations, userId, { client = prisma, now = new Date() } = {}) {
  const others = [...new Set(evaluations.filter((row) => row.evaluatorId !== userId).map((row) => row.interviewId))];
  if (others.length === 0) return evaluations;
  let open;
  try {
    const settings = await client.coffeeChatVoting.findMany({ where: { closedAt: null } });
    const cycleIds = settings.filter((voting) => votingState(voting, now) === 'OPEN').map((voting) => voting.cycleId);
    if (cycleIds.length === 0) return evaluations;
    open = await client.interview.findMany({
      where: { id: { in: others }, interviewType: 'COFFEE_CHAT', cycleId: { in: cycleIds } }, select: { id: true },
    });
  } catch (error) {
    if (isMissingTable(error)) return evaluations;
    throw error;
  }
  const hidden = new Set(open.map((interview) => interview.id));
  return evaluations.filter((row) => row.evaluatorId === userId || !hidden.has(row.interviewId));
}
