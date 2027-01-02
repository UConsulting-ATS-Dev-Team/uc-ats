// Turning coffee chat votes into the numbers recruitment ranks on.
//
// The average opens first, because candidates meet different numbers of members.
// Stars and tags add no points: a star asks for a conversation, not a score.

export const VOTE_POINTS = Object.freeze({ YES: 4, MAYBE_YES: 3, MAYBE_NO: 1, NO: 0 });
export const isVote = (value) => Object.hasOwn(VOTE_POINTS, value ?? '');

const round = (value, places) => Math.round(value * 10 ** places) / 10 ** places;
const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

/**
 * One candidate's totals. `votes` is [{ vote, tags, starred, rubric: { key: 1-5 } }];
 * one with no vote yet still counts its star and tags, never its points.
 */
export function summarizeVotes(votes, { rubric = [], resumeScore = null } = {}) {
  const cast = votes.filter((entry) => isVote(entry.vote));
  const counts = { YES: 0, MAYBE_YES: 0, MAYBE_NO: 0, NO: 0 };
  cast.forEach((entry) => { counts[entry.vote] += 1; });
  const total = cast.reduce((sum, entry) => sum + VOTE_POINTS[entry.vote], 0);

  const traits = rubric.map(({ key, label, weight = 1, tieBreak = false }) => ({
    key, label, weight, tieBreak, mean: mean(votes.map((entry) => entry.rubric?.[key]).filter(Number.isInteger)),
  }));
  const scored = traits.filter((trait) => trait.mean !== null);
  const weightOf = (list) => list.reduce((sum, trait) => sum + trait.weight, 0);
  const tieBreakers = scored.filter((trait) => trait.tieBreak);
  const tagCounts = new Map();
  votes.forEach((entry) => (entry.tags ?? []).forEach((tag) => tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1)));

  return {
    counts,
    voters: cast.length,
    average: cast.length ? round(total / cast.length, 2) : null,
    total,
    resumeScore,
    cumulative: round(total + (resumeScore ?? 0), 1),
    stars: votes.filter((entry) => entry.starred).length,
    // Out of 5 x every weight. A trait nobody scored is left out and the rest
    // scaled up, rather than counting as zero.
    rubricTotal: scored.length
      ? round((scored.reduce((sum, trait) => sum + trait.mean * trait.weight, 0) / weightOf(scored)) * weightOf(traits), 1)
      : null,
    // The average on the traits that settle a close call.
    tieBreak: tieBreakers.length ? round(mean(tieBreakers.map((trait) => trait.mean)), 2) : null,
    traits: traits.map(({ mean: average, ...trait }) => ({ ...trait, average: average === null ? null : round(average, 1) })),
    tags: [...tagCounts].map(([tag, count]) => ({ tag, count })).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag)),
  };
}
