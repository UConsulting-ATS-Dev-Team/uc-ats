import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { VOTES, plural } from '../../utils/coffeeVotes';
import StarIcon from './StarIcon';

const FILTERS = [
  { key: 'all', label: 'Everyone I met', keep: () => true },
  { key: 'missing', label: 'Missing a vote', keep: ({ entry }) => !entry.vote },
  { key: 'starred', label: 'Stood out', keep: ({ entry }) => entry.starred },
];

const touched = (entry) => Boolean(entry.vote || entry.starred || entry.note || entry.tags.length || Object.keys(entry.rubric).length);

/** Everyone who comes to the member's table, plus anyone else they marked. */
export function peopleMet(sessions, entryOf) {
  const people = new Map();
  for (const session of sessions) {
    const met = new Set((session.schedule[session.tableNumber] ?? []).flat());
    const groups = [...session.pairs, { label: null, name: null, candidates: session.unpaired ?? [] }];
    for (const pair of groups) {
      for (const candidate of pair.candidates) {
        const entry = entryOf(candidate.applicationId);
        if (met.has(pair.label) || touched(entry)) people.set(candidate.applicationId, { candidate, pair: pair.name, entry });
      }
    }
  }
  return [...people.values()];
}

/** Looking back over every vote before voting closes. */
export default function ReviewView({ sessions, settings, entryOf, starsLeft, open, onSave }) {
  const [filter, setFilter] = useState('all');
  const people = useMemo(() => peopleMet(sessions, entryOf), [sessions, entryOf]);
  const shown = people.filter(FILTERS.find(({ key }) => key === filter).keep);

  if (people.length === 0) return <p className="cv-card">Nobody to review yet. Pick your table on the Vote tab first.</p>;
  return (
    <div className="cv-stack">
      <div role="group" aria-label="Filter candidates" className="cv-group">
        {FILTERS.map(({ key, label, keep }) => (
          <button key={key} type="button" className="cv-btn cv-btn--small" aria-pressed={filter === key} onClick={() => setFilter(key)}>
            {label} ({people.filter(keep).length})
          </button>
        ))}
      </div>
      <div className="cv-scroll">
        <table className="cv-table">
          <thead><tr><th scope="col">Candidate</th><th scope="col">Pair</th><th scope="col">Your vote</th><th scope="col">Your tags and notes</th><th scope="col">Rubric</th><th scope="col">Stood out</th></tr></thead>
          <tbody>
            {shown.map(({ candidate, pair, entry }) => (
              <tr key={candidate.applicationId}>
                <th scope="row">
                  {!open && entry.vote ? <Link to={`/coffee-chat-voting/candidate/${candidate.applicationId}`}>{candidate.name}</Link> : candidate.name}
                </th>
                <td>{pair ?? 'None'}</td>
                <td>
                  <select className="cv-field" aria-label={`Your vote for ${candidate.name}`} value={entry.vote ?? ''} disabled={!open}
                    onChange={(event) => onSave(candidate.applicationId, { vote: event.target.value || null })}>
                    <option value="">Choose a vote</option>
                    {VOTES.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </td>
                <td>{entry.tags.join(', ')}{entry.note && <div className="cv-muted cv-small">{entry.note}</div>}</td>
                <td>{Object.keys(entry.rubric).length > 0 && settings.rubric.map(({ key }) => entry.rubric[key] ?? '-').join(', ')}</td>
                <td>
                  <button type="button" className="cv-btn cv-btn--star cv-btn--small" aria-pressed={entry.starred} aria-label={`${candidate.name} stood out`}
                    disabled={!open || (!entry.starred && starsLeft === 0)} onClick={() => onSave(candidate.applicationId, { starred: !entry.starred })}>
                    <StarIcon filled={entry.starred} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="cv-muted">
        {shown.length === 0 ? 'Nobody in this list.' : `Showing ${plural(shown.length, 'candidate')}.`}
        {settings.rubric.length > 0 && ` Rubric scores are in order: ${settings.rubric.map(({ label }) => label.toLowerCase()).join(', ')}.`}
      </p>
    </div>
  );
}
