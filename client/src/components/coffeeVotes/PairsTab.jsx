import { pairName, plural } from '../../utils/coffeeVotes';

/** Who is paired with whom, and the table each pair starts at. */
export default function PairsTab({ session, busy, run, api }) {
  const tables = Math.max(session.tables, Math.ceil((session.pairs.reduce((n, pair) => n + pair.candidates.length, 0) + session.unpaired.length) / 4));
  const labels = Array.from({ length: tables }, (_, i) => [`${i + 1}A`, `${i + 1}B`]).flat();
  const paired = session.pairs.reduce((n, pair) => n + pair.candidates.length, 0);
  const move = (candidate, value) => (
    <select className="cv-field" aria-label={`Pair for ${candidate.name}`} disabled={busy} value={value}
      onChange={(event) => run(() => api.setPair(candidate.signupId, event.target.value || null))}>
      <option value="">Not paired</option>
      {[...new Set([...labels, ...(value ? [value] : [])])].map((label) => <option key={label} value={label}>{pairName(label)}</option>)}
    </select>
  );
  const numbers = [...new Set(session.pairs.map((pair) => pair.number))];

  return (
    <div className="cv-stack">
      <div className="cv-row cv-bar">
        <strong role="status">{plural(paired, 'candidate')} in {plural(session.pairs.length, 'pair')} across {plural(session.tables, 'table')}</strong>
        <button type="button" className="cv-btn" disabled={busy || paired + session.unpaired.length === 0} onClick={() => run(() => api.makePairs(session.slotId))}>
          Pair by sign-up order
        </button>
      </div>
      <p className="cv-muted">Everyone starts at the table that matches their number. After each round, ↑ pairs go up one table and ↓ pairs go down one, and the ends loop around. Pairing by sign-up order replaces the pairs below.</p>
      <div className="cv-grid">
        {numbers.map((number) => (
          <section key={number} aria-label={`Table ${number}`} className="cv-card">
            <h2>Starts at table {number}</h2>
            {session.pairs.filter((pair) => pair.number === number).map((pair) => (
              <div key={pair.label} style={{ marginTop: 12 }}>
                <strong>{pair.name}</strong> <span className="cv-muted cv-small">{pair.candidates.length === 1 ? 'goes alone' : pair.candidates.length > 2 ? `${pair.candidates.length} people` : ''}</span>
                {pair.candidates.map((candidate) => (
                  <div key={candidate.applicationId} className="cv-line"><span>{candidate.name}</span>{move(candidate, pair.label)}</div>
                ))}
              </div>
            ))}
          </section>
        ))}
      </div>
      <section aria-label="Not in a pair" className="cv-card">
        <h2>Not in a pair ({session.unpaired.length})</h2>
        <p className="cv-muted cv-small">Put no-shows here. Their partner keeps the same number and arrow and goes alone, and members are not asked to vote on them.</p>
        <div className="cv-grid">
          {session.unpaired.map((candidate) => <div key={candidate.applicationId} className="cv-line"><span>{candidate.name}</span>{move(candidate, '')}</div>)}
        </div>
      </section>
    </div>
  );
}
