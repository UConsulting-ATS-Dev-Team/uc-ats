import { useEffect, useRef, useState } from 'react';
import CandidateAvatar from '../CandidateAvatar';
import { VOTES, rubricText } from '../../utils/coffeeVotes';
import StarIcon from './StarIcon';

const NOTE_SAVE_MS = 700;

/** The note saves when typing pauses, and at once when the card goes away. */
function NoteBox({ name, note, disabled, onSave }) {
  const [text, setText] = useState(note);
  const pending = useRef(null);
  const save = useRef(onSave);
  save.current = onSave;

  const flush = () => {
    if (!pending.current) return;
    clearTimeout(pending.current.timer);
    const { value } = pending.current;
    pending.current = null;
    save.current(value);
  };
  useEffect(() => () => flush(), []); // eslint-disable-line react-hooks/exhaustive-deps

  const change = (value) => {
    setText(value);
    clearTimeout(pending.current?.timer);
    pending.current = { value, timer: setTimeout(flush, NOTE_SAVE_MS) };
  };
  return (
    <textarea className="cv-field" rows={3} maxLength={2000} aria-label={`Note about ${name}`} placeholder="One real example for each score"
      value={text} disabled={disabled} onChange={(event) => change(event.target.value)} onBlur={flush} />
  );
}

/** One candidate at the table: vote, star, tags, rubric and note. Every tap saves. */
export default function VoteCard({ candidate, entry, settings, starsLeft, disabled, onSave }) {
  const [noteOpen, setNoteOpen] = useState(Boolean(entry.note));
  const toggleTag = (tag) =>
    onSave({ tags: entry.tags.includes(tag) ? entry.tags.filter((item) => item !== tag) : [...entry.tags, tag] });

  return (
    <section aria-label={candidate.name} className={`cv-card cv-person${entry.vote ? ' cv-person--voted' : ''}`}>
      <div className="cv-group" style={{ flexWrap: 'nowrap', gap: 12 }}>
        <CandidateAvatar applicant={candidate} className="cv-avatar" fallbackClassName="cv-avatar" />
        <div style={{ minWidth: 0 }}>
          <h2>{candidate.name}</h2>
          <p className="cv-muted cv-small">{[candidate.major, candidate.year].filter(Boolean).join(', ')}</p>
        </div>
      </div>
      <div role="group" aria-label={`Your vote for ${candidate.name}`} className="cv-votes">
        {VOTES.map(({ value, label }) => (
          <button key={value} type="button" className="cv-btn" aria-pressed={entry.vote === value} disabled={disabled}
            onClick={() => onSave({ vote: entry.vote === value ? null : value })}>{label}</button>
        ))}
      </div>
      <button type="button" className="cv-btn cv-btn--star" aria-pressed={entry.starred}
        disabled={disabled || (!entry.starred && starsLeft === 0)} onClick={() => onSave({ starred: !entry.starred })}>
        <StarIcon filled={entry.starred} />Stood out
      </button>
      {settings.tags.length > 0 && (
        <div role="group" aria-label={`Tags for ${candidate.name}`}>
          <h3>Tags</h3>
          <div className="cv-group" style={{ gap: 6 }}>
            {settings.tags.map((tag) => (
              <button key={tag} type="button" className="cv-btn cv-btn--pill" aria-pressed={entry.tags.includes(tag)} disabled={disabled}
                onClick={() => toggleTag(tag)}>{tag}</button>
            ))}
          </div>
        </div>
      )}
      {settings.rubric.length > 0 && (
        <div>
          <h3 className="cv-line" style={{ padding: 0 }}><span>Rubric, 1 low to 5 high</span><span style={{ whiteSpace: 'nowrap' }}>{rubricText(settings.rubric, entry.rubric)}</span></h3>
          {settings.rubric.map(({ key, label, weight = 1 }) => (
            <div key={key} role="group" aria-label={`${label} for ${candidate.name}`}>
              <div className="cv-muted cv-small" style={{ marginBottom: 4 }}>{label}{weight > 1 && ` ×${weight}`}</div>
              <div className="cv-scale">
                {[1, 2, 3, 4, 5].map((score) => (
                  <button key={score} type="button" className="cv-btn" aria-pressed={entry.rubric[key] === score} disabled={disabled}
                    onClick={() => onSave({ rubric: { [key]: entry.rubric[key] === score ? null : score } })}>{score}</button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
      {noteOpen
        ? <NoteBox name={candidate.name} note={entry.note} disabled={disabled} onSave={(note) => onSave({ note })} />
        : <button type="button" className="cv-link" disabled={disabled} onClick={() => setNoteOpen(true)}>+ Add a note</button>}
    </section>
  );
}
