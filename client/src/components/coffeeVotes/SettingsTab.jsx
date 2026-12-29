import { useState } from 'react';
import { formatWhen } from '../../utils/coffeeVotes';

const pad = (n) => String(n).padStart(2, '0');
/** A stored time as the value of a datetime-local box, in the viewer's own time zone. */
const toLocalInput = (value) => {
  if (!value) return '';
  const d = new Date(value);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** Stars, spots, closing time, tags and rubric, and opening or closing voting. */
export default function SettingsTab({ settings, busy, run, api }) {
  const [form, setForm] = useState(() => ({
    starsPerMember: settings.starsPerMember, spots: settings.spots, rounds: settings.rounds,
    closesAt: toLocalInput(settings.closesAt), tags: settings.tags.join(', '), rubric: settings.rubric, remindersEnabled: settings.remindersEnabled,
  }));
  const [confirming, setConfirming] = useState(false);
  const set = (patch) => setForm({ ...form, ...patch });
  const isNew = settings.state === 'NOT_SET_UP';

  const save = (event) => {
    event.preventDefault();
    const closesAt = form.closesAt ? new Date(form.closesAt).toISOString() : null;
    run(() => api.saveSettings({
      starsPerMember: Number(form.starsPerMember), spots: Number(form.spots), rounds: Number(form.rounds),
      // Only when changed: a new closing time earns a new reminder.
      ...(form.closesAt !== toLocalInput(settings.closesAt) ? { closesAt } : {}),
      tags: form.tags.split(','), rubric: form.rubric, remindersEnabled: form.remindersEnabled,
    }));
  };
  const number = (key, label, help, min, max) => (
    <label key={key}><strong>{label}</strong><div className="cv-muted cv-small">{help}</div>
      <input className="cv-field" type="number" required min={min} max={max} value={form[key]} onChange={(event) => set({ [key]: event.target.value })} style={{ width: 110, marginTop: 4 }} />
    </label>
  );

  return (
    <form className="cv-stack" onSubmit={save}>
      <div className="cv-row cv-bar">
        <strong role="status">
          {isNew ? 'Voting is off for this cycle. Save these settings to turn it on.'
            : settings.state === 'OPEN' ? `Voting is open${settings.closesAt ? ` until ${formatWhen(settings.closesAt)}` : ', with no closing time'}.`
              : `Voting closed ${formatWhen(settings.closedAt ?? settings.closesAt)}.`}
        </strong>
        {settings.state === 'CLOSED' && <button type="button" className="cv-btn" disabled={busy} onClick={() => run(api.reopen)}>Reopen voting</button>}
        {settings.state === 'OPEN' && !confirming && <button type="button" className="cv-btn" disabled={busy} onClick={() => setConfirming(true)}>Close voting now</button>}
        {settings.state === 'OPEN' && confirming && (
          <div className="cv-group">Members will not be able to change votes.
            <button type="button" className="cv-btn cv-btn--primary" disabled={busy} onClick={() => { setConfirming(false); run(api.close); }}>Close voting</button>
            <button type="button" className="cv-btn" onClick={() => setConfirming(false)}>Cancel</button>
          </div>
        )}
      </div>
      <div className="cv-grid cv-card">
        {number('starsPerMember', 'Stars per member', 'How many people each member can mark as standing out.', 0, 20)}
        {number('spots', 'Spots in the first round', 'Where the deliberation line sits.', 1, 200)}
        {number('rounds', 'Rounds per session', 'How many times pairs change tables.', 1, 30)}
        <label><strong>Voting closes</strong><div className="cv-muted cv-small">Leave empty to close it by hand.</div>
          <input className="cv-field" type="datetime-local" value={form.closesAt} onChange={(event) => set({ closesAt: event.target.value })} style={{ marginTop: 4 }} />
        </label>
      </div>
      <div className="cv-card cv-stack">
        <label><strong>Tags</strong><div className="cv-muted cv-small">Separate them with commas.</div>
          <input className="cv-field" value={form.tags} onChange={(event) => set({ tags: event.target.value })} style={{ width: '100%', marginTop: 4 }} />
        </label>
        <div role="group" aria-label="Rubric traits"><strong>Rubric traits</strong><div className="cv-muted cv-small">Members score each one from 1 to 5. Renaming a trait keeps its scores; removing one hides them.</div>
          {form.rubric.map((trait, index) => (
            <div key={index} className="cv-group" style={{ marginTop: 8 }}>
              <input className="cv-field" required maxLength={60} aria-label={`Trait ${index + 1}`} value={trait.label}
                onChange={(event) => set({ rubric: form.rubric.map((row, i) => (i === index ? { ...row, label: event.target.value } : row)) })} />
              <button type="button" className="cv-link" onClick={() => set({ rubric: form.rubric.filter((_, i) => i !== index) })}>Remove</button>
            </div>
          ))}
          {form.rubric.length < 8 && <button type="button" className="cv-link" style={{ marginTop: 10 }} onClick={() => set({ rubric: [...form.rubric, { label: '' }] })}>+ Add a trait</button>}
        </div>
        <label className="cv-group"><input type="checkbox" checked={form.remindersEnabled} onChange={(event) => set({ remindersEnabled: event.target.checked })} />
          Email members when the last session ends, and an hour before closing if they are missing votes
        </label>
      </div>
      <div><button type="submit" className="cv-btn cv-btn--primary" disabled={busy}>{isNew ? 'Turn on voting' : 'Save settings'}</button></div>
    </form>
  );
}
