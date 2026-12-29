import { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import AccessControl from '../components/AccessControl';
import ReviewView from '../components/coffeeVotes/ReviewView';
import VoteView from '../components/coffeeVotes/VoteView';
import { coffeeVotesApi, errorText, formatWhen, plural } from '../utils/coffeeVotes';
import '../styles/CoffeeVotes.css';

// Members vote on the people at their table, then look back over their votes.
// Nobody sees another member's vote until voting closes; the rules live in
// server/src/services/coffeeVotes/voting.js.

const EMPTY = Object.freeze({ vote: null, note: '', tags: [], starred: false, rubric: {} });
const merge = (entry, patch) => ({ ...entry, ...patch, rubric: { ...entry.rubric, ...patch.rubric } });

/** The session running now, or else the next one, or else the last. */
export function currentSession(sessions, now = Date.now()) {
  return sessions.find((session) => new Date(session.endTime).getTime() > now) ?? sessions[sessions.length - 1];
}

function CoffeeChatVotingPage() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'review' ? 'review' : 'vote';
  const [data, setData] = useState(null);
  const [slotId, setSlotId] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(0);
  // Saves go out one after another, so the last tap is the one that sticks.
  const queue = useRef(Promise.resolve());

  const load = useCallback(async () => {
    const mine = await coffeeVotesApi.mine();
    setData(mine);
    setSlotId((current) => current ?? currentSession(mine.sessions)?.slotId ?? null);
  }, []);
  useEffect(() => { load().catch((err) => setError(errorText(err))); }, [load]);

  const entryOf = useCallback((applicationId) => data?.votes[applicationId] ?? EMPTY, [data]);

  const enqueue = (task) => {
    setSaving((count) => count + 1);
    queue.current = queue.current.then(task).then(() => setError('')).catch(async (err) => {
      setError(`That was not saved. ${errorText(err)}`);
      // Show what the server has, not what the screen assumed.
      await load().catch(() => {});
    }).finally(() => setSaving((count) => count - 1));
  };

  const save = (applicationId, patch) => {
    setData((prev) => ({ ...prev, votes: { ...prev.votes, [applicationId]: merge(prev.votes[applicationId] ?? EMPTY, patch) } }));
    enqueue(() => coffeeVotesApi.saveVote(applicationId, patch));
  };
  const chooseTable = (tableNumber) => {
    setData((prev) => ({ ...prev, sessions: prev.sessions.map((item) => (item.slotId === slotId ? { ...item, tableNumber } : item)) }));
    enqueue(() => coffeeVotesApi.chooseTable(slotId, tableNumber));
  };

  if (!data) return <div className="cv">{error ? <p role="alert" className="cv-error">{error}</p> : <p role="status">Loading your coffee chats...</p>}</div>;

  const { settings, sessions } = data;
  const open = settings.state === 'OPEN';
  const session = sessions.find((item) => item.slotId === slotId);
  const starsLeft = Math.max(0, settings.starsPerMember - Object.values(data.votes).filter((entry) => entry.starred).length);
  const show = (next) => setParams(next === 'review' ? { view: 'review' } : {});

  return (
    <div className="cv cv-stack">
      <div className="cv-row">
        <div>
          <h1>Coffee chat voting</h1>
          <p className="cv-muted">{view === 'vote' ? 'Vote while you talk. Your table fills in with the right pairs each round.' : 'Look back over everyone you met. Star the candidates who stood out.'}</p>
        </div>
        {session && open && (
          <div className="cv-group cv-muted" style={{ gap: 16 }}>
            <span role="status">{saving > 0 ? 'Saving...' : 'All changes saved'}</span><strong>{plural(starsLeft, 'star')} left</strong>
          </div>
        )}
      </div>
      {error && <p role="alert" className="cv-error">{error}</p>}
      {settings.state === 'NOT_SET_UP' && <p className="cv-card">Coffee chat voting has not been set up for this cycle yet.</p>}
      {settings.state !== 'NOT_SET_UP' && !session && <p className="cv-card">You are not on a coffee chat session yet. You can sign up to staff one from My Interviews.</p>}
      {session && (
        <>
          {!open && <p className="cv-bar">Voting has closed. Your votes are final, and Review my votes now links to how everyone voted.</p>}
          {open && settings.closesAt && <p className="cv-bar">Voting closes {formatWhen(settings.closesAt)}. You can see how other members voted after that.</p>}
          <div role="tablist" aria-label="Voting views" className="cv-tabs">
            <button type="button" role="tab" aria-selected={view === 'vote'} onClick={() => show('vote')}>Vote</button>
            <button type="button" role="tab" aria-selected={view === 'review'} onClick={() => show('review')}>Review my votes</button>
          </div>
          {view === 'vote' && sessions.length > 1 && (
            <div role="group" aria-label="Session" className="cv-group">
              {sessions.map((item) => (
                <button key={item.slotId} type="button" className="cv-btn cv-btn--small" aria-pressed={item.slotId === slotId} onClick={() => setSlotId(item.slotId)}>
                  {item.title}, {formatWhen(item.startTime)}
                </button>
              ))}
            </div>
          )}
          {view === 'vote'
            ? <VoteView key={slotId} session={session} settings={settings} entryOf={entryOf} starsLeft={starsLeft} open={open} onSave={save} onTable={chooseTable} onReview={() => show('review')} />
            : <ReviewView sessions={sessions} settings={settings} entryOf={entryOf} starsLeft={starsLeft} open={open} onSave={save} />}
        </>
      )}
    </div>
  );
}

export default function CoffeeChatVoting() {
  return <AccessControl allowedRoles={['ADMIN', 'MEMBER']}><CoffeeChatVotingPage /></AccessControl>;
}
