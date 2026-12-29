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
]);

/** The ↑/↓ name for a label, as the server writes it (services/coffeeVotes/rotation.js). */
export const pairName = (label) => (label ? label.replace(/[A-Z]$/, (letter) => ((letter.charCodeAt(0) - 65) % 2 === 0 ? '↑' : '↓')) : null);

export const errorText = (error) => (error?.message || 'Something went wrong.').replace(/ \(Status: \d+\)$/, '');

export const formatWhen = (value) =>
  value ? new Date(value).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';

export const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** Highest first. Ties go to the higher average, then more points. No votes ranks last. */
export function rankCandidates(candidates, by = 'average') {
  return [...candidates]
    .sort((a, b) =>
      (b.voters > 0) - (a.voters > 0) || (b[by] ?? -1) - (a[by] ?? -1) ||
      (b.average ?? -1) - (a.average ?? -1) || b.total - a.total || a.name.localeCompare(b.name))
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
