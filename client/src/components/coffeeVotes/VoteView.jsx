import { useEffect, useState } from 'react';
import { plural } from '../../utils/coffeeVotes';
import RubricGuide from './RubricGuide';
import VoteCard from './VoteCard';

const roundKey = (slotId) => `coffee-round:${slotId}`;
const readRound = (slotId) => {
  try { return Number(sessionStorage.getItem(roundKey(slotId))) || 1; } catch { return 1; }
};

const travel = (pair, tables) => {
  const next = ((pair.at - 1 + (pair.up ? 1 : -1) + tables) % tables) + 1;
  return `goes ${pair.up ? 'up' : 'down'} to table ${next} next`;
};

/** Voting at the table: the pairs due this round, filled in from the table number. */
export default function VoteView({ session, settings, entryOf, starsLeft, open, onSave, onTable, onReview }) {
  const [round, setRound] = useState(() => readRound(session.slotId));
  // Pairs the member said are really here, when a table runs ahead or behind.
  const [swaps, setSwaps] = useState({});
  const table = session.tableNumber;
  const schedule = session.schedule[table] ?? [];
  const rounds = schedule.length;
  const current = Math.min(round, Math.max(rounds, 1));

  useEffect(() => {
    try { sessionStorage.setItem(roundKey(session.slotId), String(current)); } catch { /* only a convenience */ }
  }, [session.slotId, current]);

  const due = schedule[current - 1] ?? [];
  const slots = due.map((label, index) => swaps[`${table}:${current}:${index}`] ?? label);
  const pairs = slots.map((label) => session.pairs.find((pair) => pair.label === label));
  const people = pairs.flatMap((pair) => pair?.candidates ?? []);
  const voted = people.filter((person) => entryOf(person.applicationId).vote).length;
  const nextButton = (
    <button type="button" className="cv-btn cv-btn--primary" disabled={current >= rounds} onClick={() => setRound(current + 1)}>Next round</button>
  );

  return (
    <div className="cv-stack">
      <div className="cv-row cv-bar">
        <label className="cv-group" style={{ fontWeight: 600 }}>Your table
          <select className="cv-field" style={{ minWidth: 90, fontWeight: 600 }} value={table ?? ''} disabled={!open}
            onChange={(event) => onTable(Number(event.target.value))}>
            <option value="" disabled>Pick</option>
            {Array.from({ length: Math.max(session.tables, table ?? 0) }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
          </select>
        </label>
        {rounds > 0 && (
          <div className="cv-group">
            <button type="button" className="cv-btn" disabled={current === 1} onClick={() => setRound(current - 1)}>Previous round</button>
            <strong role="status" style={{ minWidth: 116, textAlign: 'center', fontSize: 18 }}>Round {current} of {rounds}</strong>
            {nextButton}
          </div>
        )}
      </div>
      {session.tables === 0 && <p className="cv-card">Candidates have not been paired yet. They show up here once recruitment pairs them.</p>}
      {session.tables > 0 && !table && <p className="cv-card">Pick the number on your table to see who is coming. You only do this once.</p>}
      {table && session.tables > 0 && rounds === 0 && <p className="cv-card">No pairs come to table {table}. Check the number on your table.</p>}

      {people.length > 0 && <RubricGuide rubric={settings.rubric} />}
      <div className="cv-pairs">
        {pairs.map((pair, index) => pair && (
          <section key={`${index}:${pair.label}`} aria-label={`Pair ${pair.name}`} className="cv-card cv-stack" style={{ gap: 12 }}>
            <div className="cv-row">
              <div className="cv-group" style={{ gap: 12 }}>
                <span className="cv-pair-name">{pair.name}</span>
                <span className="cv-muted">{current < rounds ? travel({ ...pair, at: table }, session.tables) : 'last round'}</span>
              </div>
              <label className="cv-group cv-muted cv-small">Different pair here?
                <select className="cv-field" value={pair.label}
                  onChange={(event) => setSwaps({ ...swaps, [`${table}:${current}:${index}`]: event.target.value })}>
                  {session.pairs.map((option) => <option key={option.label} value={option.label}>{option.name}</option>)}
                </select>
              </label>
            </div>
            <div className="cv-people">
              {pair.candidates.map((candidate) => (
                <VoteCard key={candidate.applicationId} candidate={candidate} entry={entryOf(candidate.applicationId)} settings={settings}
                  starsLeft={starsLeft} disabled={!open} onSave={(patch) => onSave(candidate.applicationId, patch)} />
              ))}
            </div>
          </section>
        ))}
      </div>
      {people.length > 0 && (
        <div className="cv-row">
          <p role="status" className="cv-muted">{voted} of {plural(people.length, 'vote')} in for this round</p>
          {current < rounds ? nextButton : <button type="button" className="cv-btn cv-btn--primary" onClick={onReview}>Review my votes</button>}
        </div>
      )}
    </div>
  );
}
