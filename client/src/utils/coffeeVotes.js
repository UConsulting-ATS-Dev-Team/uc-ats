import apiClient from './api';

// Coffee chat voting (server/src/routes/coffeeVotes.js): its endpoints, and how
// the results are ranked and split for deliberations. Votes, averages and points
// come from the server already added up; ordering them is a view, so it is here.

const base = '/coffee-votes';

export const coffeeVotesApi = {
  status: () => apiClient.get(`${base}/status`),
  mine: () => apiClient.get(`${base}/mine`),
  chooseTable: (slotId, tableNumber) => apiClient.put(`${base}/sessions/${slotId}/table`, { tableNumber }),
  saveVote: (applicationId, patch) => apiClient.put(`${base}/votes/${applicationId}`, patch),
  candidate: (applicationId) => apiClient.get(`${base}/candidates/${applicationId}`),

  setup: () => apiClient.get(`${base}/setup`),
  saveSettings: (settings) => apiClient.put(`${base}/settings`, settings),
  setTable: (assignmentId, tableNumber) => apiClient.put(`${base}/tables/${assignmentId}`, { tableNumber }),
  close: () => apiClient.post(`${base}/close`, {}),
  reopen: () => apiClient.post(`${base}/reopen`, {}),
  results: () => apiClient.get(`${base}/results`),
  discuss: (applicationId, include) => apiClient.put(`${base}/discussion/${applicationId}`, { include }),

  // Pairs, staffing and decisions are the endpoints Interviews and Staging already use.
  makePairs: (slotId) => apiClient.post(`/admin/interviews/slots/${slotId}/groups`, { size: 2 }),
  setPair: (signupId, groupLabel) => apiClient.patch(`/admin/interviews/slot-signups/${signupId}/group`, { groupLabel }),
  addMember: (slotId, userId) => apiClient.post(`/admin/interviews/slots/${slotId}/interviewers`, { userId }),
  decide: (applicationId, decision) => apiClient.post('/admin/save-decision', { candidateId: applicationId, decision, phase: 'coffee' }),
};

export const VOTES = Object.freeze([
  { value: 'YES', label: 'Yes', points: 4 },
  { value: 'MAYBE_YES', label: 'Maybe-Yes', points: 3 },
  { value: 'MAYBE_NO', label: 'Maybe-No', points: 1 },
  { value: 'NO', label: 'No', points: 0 },
]);
export const voteLabel = (value) => VOTES.find((vote) => vote.value === value)?.label ?? 'No vote';

export const SORTS = Object.freeze([
  { key: 'average', label: 'Average vote' },
  { key: 'total', label: 'Total points' },
  { key: 'cumulative', label: 'Cumulative total' },
  { key: 'rubricTotal', label: 'Rubric total' },
]);

/** The ↑/↓ name for a label, as the server writes it (services/coffeeVotes/rotation.js). */
export const pairName = (label) => (label ? label.replace(/[A-Z]$/, (letter) => ((letter.charCodeAt(0) - 65) % 2 === 0 ? '↑' : '↓')) : null);

export const errorText = (error) => (error?.message || 'Something went wrong.').replace(/ \(Status: \d+\)$/, '');

export const formatWhen = (value) =>
  value ? new Date(value).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';

export const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

export const rubricMax = (rubric) => rubric.reduce((sum, { weight = 1 }) => sum + weight * 5, 0);

/** One member's weighted total, or null until every trait has a score. */
export function rubricTotal(rubric, scores) {
  if (rubric.length === 0 || rubric.some(({ key }) => !scores[key])) return null;
  return rubric.reduce((sum, { key, weight = 1 }) => sum + scores[key] * weight, 0);
}

/** "78 / 100", "2 of 5 scored", or nothing when no trait has a score. */
export function rubricText(rubric, scores) {
  const count = rubric.filter(({ key }) => scores[key]).length;
  if (count === 0) return '';
  const total = rubricTotal(rubric, scores);
  return total === null ? `${count} of ${rubric.length} scored` : `${total} / ${rubricMax(rubric)}`;
}

/**
 * Rows copied from a spreadsheet as rubric traits: trait, ask, a 1, a 5, weight,
 * and "yes" for a trait that settles close calls. A heading row is skipped.
 */
export function parseRubric(text) {
  return text.split(/\r?\n/).map((line) => line.split('\t').map((cell) => cell.trim()))
    .filter(([label, ask]) => label && !(/^trait$/i.test(label) && /^ask$/i.test(ask ?? '')))
    .map(([label, ask = '', low = '', high = '', weight = '', tieBreak = '']) => ({
      label, ask, low, high, weight: Number(weight.replace(/^[×x]/i, '')) || 1, tieBreak: /^y/i.test(tieBreak),
    }));
}

/**
 * Highest first. A tie goes to the higher average vote, then to the traits set to
 * settle close calls, then to more points. No votes ranks last.
 */
export function rankCandidates(candidates, by = 'average') {
  return [...candidates]
    .sort((a, b) =>
      (b.voters > 0) - (a.voters > 0) || (b[by] ?? -1) - (a[by] ?? -1) ||
      (b.average ?? -1) - (a.average ?? -1) || (b.tieBreak ?? -1) - (a.tieBreak ?? -1) || b.total - a.total || a.name.localeCompare(b.name))
    .map((candidate, index) => ({ ...candidate, rank: index + 1 }));
}

const NEAR_LINE = 3;
const MANY_STARS = 3;
const SPLIT = 3;
const FEW_VOTERS = 6;

/** Why a ranked candidate should be talked about, or an empty list. */
export function discussReasons(candidate, spots) {
  const { rank, stars, voters, counts } = candidate;
  const reasons = [];
  if (rank > spots - NEAR_LINE && rank <= spots + NEAR_LINE) reasons.push('Close to the line');
  if (rank > spots && stars >= MANY_STARS) reasons.push(`${stars} stars, but below the line`);
  if (counts.YES >= SPLIT && counts.NO >= SPLIT) reasons.push(`Split: ${counts.YES} Yes, ${counts.NO} No`);
  if (voters <= FEW_VOTERS) reasons.push(`Only ${plural(voters, 'member')} voted`);
  return reasons;
}

/** { above, discuss, below }. `overrides` is recruitment's own add/remove by application id. */
export function deliberationColumns(candidates, { by, spots, overrides = {} }) {
  const columns = { above: [], discuss: [], below: [] };
  for (const candidate of rankCandidates(candidates, by)) {
    const reasons = discussReasons(candidate, spots);
    const discussing = overrides[candidate.applicationId] ?? reasons.length > 0;
    const row = { ...candidate, reasons: reasons.length ? reasons : ['Added by recruitment'] };
    if (discussing) columns.discuss.push(row);
    else columns[candidate.rank <= spots ? 'above' : 'below'].push(row);
  }
  return columns;
}
