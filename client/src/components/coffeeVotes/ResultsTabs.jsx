import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { SORTS, VOTES, deliberationColumns, plural, rankCandidates, rubricMax } from '../../utils/coffeeVotes';

const candidateLink = (row) => <Link to={`/coffee-chat-voting/candidate/${row.applicationId}`} style={{ fontWeight: 600 }}>{row.name}</Link>;
const shown = (row, by) => (row[by] === null ? (by === 'rubricTotal' ? 'No scores' : 'No votes') : by === 'average' ? row.average.toFixed(2) : by === 'cumulative' ? row.cumulative.toFixed(1) : by === 'rubricTotal' ? row.rubricTotal.toFixed(1) : String(row.total));

export const DECISIONS = [
  { value: 'yes', label: 'Yes' }, { value: 'maybe_yes', label: 'Maybe-Yes' }, { value: 'maybe_no', label: 'Maybe-No' }, { value: 'no', label: 'No' },
];
export function DecisionSelect({ row, disabled, onDecide }) {
  return (
    <select className="cv-field" aria-label={`Decision for ${row.name}`} value={(row.decision ?? '').toLowerCase()} disabled={disabled}
      onChange={(event) => onDecide(row.applicationId, event.target.value)}>
      <option value="" disabled>Pending</option>
      {DECISIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
    </select>
  );
}

export function SortPicker({ by, onChange }) {
  return (
    <div role="group" aria-label="Rank by" className="cv-group"><span className="cv-muted">Rank by</span>
      {SORTS.map(({ key, label }) => <button key={key} type="button" className="cv-btn cv-btn--small" aria-pressed={by === key} onClick={() => onChange(key)}>{label}</button>)}
    </div>
  );
}

export function VoteBar({ counts }) {
  const cast = VOTES.filter(({ value }) => counts[value] > 0);
  const text = cast.map(({ value, label }) => `${counts[value]} ${label}`).join(', ') || 'No votes';
  if (cast.length === 0) return <span className="cv-muted">{text}</span>;
  return (
    <div role="img" aria-label={text} title={text} className="cv-votebar">
      {cast.map(({ value }) => <span key={value} className={`cv-v-${value}`} style={{ flex: counts[value] }}>{counts[value]}</span>)}
    </div>
  );
}

/** While voting is open: who still owes votes, and nothing about how anyone voted. */
export function ProgressTable({ progress }) {
  const done = progress.filter((row) => row.met > 0 && row.missing === 0).length;
  return (
    <div className="cv-stack">
      <p className="cv-bar"><strong>Results are hidden until voting closes.</strong> {done} of {plural(progress.length, 'member')} finished.</p>
      <div className="cv-scroll"><table className="cv-table">
        <thead><tr><th scope="col">Member</th><th scope="col" className="num">Candidates at their table</th><th scope="col" className="num">Still need a vote</th><th scope="col" className="num">Stars left</th></tr></thead>
        <tbody>{progress.map((row) => (
          <tr key={row.userId}><th scope="row">{row.name}</th><td className="num">{row.met || 'No table yet'}</td><td className="num">{row.missing}</td><td className="num">{row.starsLeft}</td></tr>
        ))}</tbody>
      </table></div>
    </div>
  );
}

export function DeliberationTab({ results, by, onSort, busy, onSpots, onDiscuss, onLiveVote }) {
  const { settings, candidates, discussion } = results;
  const { above, discuss, below } = useMemo(
    () => deliberationColumns(candidates, { by, spots: settings.spots, overrides: discussion }), [candidates, by, settings.spots, discussion]);
  const left = Math.max(0, settings.spots - above.length);
  const closeCall = settings.rubric.filter((trait) => trait.tieBreak).map((trait) => trait.label).join(' and ');
  const column = (title, rows, { discussing = false } = {}) => (
    <section aria-label={title} className={`cv-card${discussing ? ' cv-discuss' : ''}`}>
      <h2>{title} ({rows.length})</h2>
      <ol>{rows.map((row) => (
        <li key={row.applicationId}>
          <span className="cv-muted">{row.rank}</span>
          <div style={{ minWidth: 0 }}>{candidateLink(row)}
            <div className="cv-muted cv-small">{shown(row, by)}{by === 'average' ? '' : ' points'}, {plural(row.voters, 'vote')}</div>
            {discussing && <div className="cv-small">{row.reasons.join('. ')}{row.tieBreak !== null && closeCall && `. Close call score ${row.tieBreak.toFixed(1)} of 5`}</div>}
          </div>
          <button type="button" className="cv-btn cv-btn--small" disabled={busy} onClick={() => onDiscuss(row.applicationId, !discussing)}
            aria-label={discussing ? `Remove ${row.name} from discussion` : `Discuss ${row.name}`}>{discussing ? 'Remove' : 'Discuss'}</button>
        </li>
      ))}</ol>
    </section>
  );
  return (
    <div className="cv-stack">
      <section className="cv-row cv-bar">
        <div><h2 role="status">{plural(left, 'spot')} left for {plural(discuss.length, 'candidate')}</h2>
          <p>{above.length} of {candidates.length} candidates are above the line and {below.length} are below it.</p></div>
        <button type="button" className="cv-btn cv-btn--primary" disabled={busy || discuss.length === 0} onClick={() => onLiveVote(discuss.map((row) => row.applicationId))}>
          Start live vote on these {discuss.length}
        </button>
      </section>
      <div className="cv-row">
        <div className="cv-group"><span>Spots in the first round</span>
          <button type="button" className="cv-btn cv-btn--small" aria-label="Fewer spots" disabled={busy || settings.spots <= 1} onClick={() => onSpots(settings.spots - 1)}>-</button>
          <strong>{settings.spots}</strong>
          <button type="button" className="cv-btn cv-btn--small" aria-label="More spots" disabled={busy} onClick={() => onSpots(settings.spots + 1)}>+</button>
        </div>
        <SortPicker by={by} onChange={onSort} />
      </div>
      <p className="cv-muted">These lists are a starting point. Nobody advances or is cut until recruitment records a decision.{closeCall && ` The close call score is the average on ${closeCall}.`}</p>
      <div className="cv-columns">
        {column('Above the line', above)}
        {column('To discuss', discuss, { discussing: true })}
        {column('Below the line', below)}
      </div>
    </div>
  );
}

export function RankingTab({ results, by, onSort, busy, onDecide }) {
  const [query, setQuery] = useState('');
  const ranks = useMemo(() => Object.fromEntries(SORTS.map(({ key }) => [
    key, new Map(rankCandidates(results.candidates, key).map((row) => [row.applicationId, row.rank]))])), [results.candidates]);
  const rows = rankCandidates(results.candidates, by).filter((row) => row.name.toLowerCase().includes(query.trim().toLowerCase()));
  const cell = (row, key) => <td className="num" style={by === key ? { fontWeight: 700 } : undefined}>{shown(row, key)}<div className="cv-muted cv-small">#{ranks[key].get(row.applicationId)}</div></td>;
  return (
    <div className="cv-stack">
      <div className="cv-row"><SortPicker by={by} onChange={onSort} />
        <input type="search" className="cv-field" aria-label="Search candidates" placeholder="Search by name" value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>
      <div className="cv-scroll"><table className="cv-table">
        <thead><tr><th scope="col">Rank</th><th scope="col">Candidate</th><th scope="col">Votes</th><th scope="col" className="num">Average</th><th scope="col" className="num">Points</th><th scope="col" className="num">Resume round</th><th scope="col" className="num">Cumulative</th><th scope="col" className="num">Rubric / {rubricMax(results.settings.rubric)}</th><th scope="col" className="num">Stars</th><th scope="col">Decision</th></tr></thead>
        <tbody>{rows.map((row) => (
          <tr key={row.applicationId}>
            <td>{row.rank}</td>
            <th scope="row">{candidateLink(row)}<div className="cv-muted cv-small">{[row.major, row.year].filter(Boolean).join(', ')}</div></th>
            <td><VoteBar counts={row.counts} /><div className="cv-muted cv-small">{plural(row.voters, 'member')} voted</div></td>
            {cell(row, 'average')}{cell(row, 'total')}
            <td className="num">{row.resumeScore.toFixed(1)}</td>
            {cell(row, 'cumulative')}
            {cell(row, 'rubricTotal')}<td className="num">{row.stars}</td>
            <td><DecisionSelect row={row} disabled={busy} onDecide={onDecide} /></td>
          </tr>
        ))}</tbody>
      </table></div>
      <div className="cv-group cv-muted cv-small" style={{ gap: 16 }}>
        {VOTES.map(({ value, label, points }) => <span key={value}><span className={`cv-key cv-v-${value}`} />{label} {points}</span>)}
        <span>Cumulative is coffee chat points plus the resume round score. Ties go to the higher average, then the close call traits.</span>
      </div>
    </div>
  );
}
