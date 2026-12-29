// Which pairs sit at which table in each round of a coffee chat session.
//
// Pure, like interviewSignupPolicy.js, which hands out the labels this reads.
// "9A" and "9B" both start at table 9. After each round every A pair goes up
// one table and every B pair goes down one, and the ends loop around. People see
// them as 9↑ and 9↓. Four candidates sit at a table: one pair going each way.

export function parsePair(label) {
  const match = /^(\d+)([A-Z])$/.exec(label ?? '');
  if (!match) return null;
  // Labels past B only exist where somebody typed one; alternate them.
  const up = (match[2].charCodeAt(0) - 65) % 2 === 0;
  return { label, number: Number(match[1]), up, name: `${match[1]}${up ? '↑' : '↓'}` };
}

const wrap = (n, tables) => ((((n - 1) % tables) + tables) % tables) + 1;

/** How many tables a session's pairs fill: the highest number in use. */
export const tableCount = (labels) => Math.max(0, ...labels.map((label) => parsePair(label)?.number ?? 0));

/** The table a pair is at in `round`, counting rounds from 1. */
export function tableFor(label, round, tables) {
  const pair = parsePair(label);
  if (!pair || tables < 1) return null;
  return wrap(pair.number + (pair.up ? 1 : -1) * (round - 1), tables);
}

/**
 * { [table]: [labels in round 1, labels in round 2, ...] }. Rounds stop at the
 * number of tables, after which every table would meet the same pairs again.
 */
export function buildSchedule(labels, rounds) {
  const pairs = [...new Set(labels)].filter(parsePair).sort((a, b) => parsePair(a).number - parsePair(b).number || a.localeCompare(b));
  const tables = tableCount(pairs);
  const total = Math.min(rounds, tables);
  const schedule = {};
  for (let table = 1; table <= tables; table += 1) {
    schedule[table] = Array.from({ length: total }, (_, i) => pairs.filter((label) => tableFor(label, i + 1, tables) === table));
  }
  return schedule;
}

/** Every pair a table meets across the session. */
export const pairsMet = (schedule, table) => [...new Set((schedule[table] ?? []).flat())];
