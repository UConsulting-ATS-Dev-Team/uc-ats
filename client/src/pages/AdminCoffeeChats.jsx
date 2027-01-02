import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import AccessControl from '../components/AccessControl';
import MembersTab from '../components/coffeeVotes/MembersTab';
import PairsTab from '../components/coffeeVotes/PairsTab';
import { DeliberationTab, ProgressTable, RankingTab } from '../components/coffeeVotes/ResultsTabs';
import SettingsTab from '../components/coffeeVotes/SettingsTab';
import { coffeeVotesApi as api, errorText, formatWhen } from '../utils/coffeeVotes';
import liveVoteApi from '../utils/liveVoteApi';
import '../styles/CoffeeVotes.css';

// Interviews -> Coffee Chat Voting. Pairs, tables and settings before the event;
// the ranking and deliberation view once voting closes.

const TABS = [
  { key: 'pairs', label: 'Candidate pairs' },
  { key: 'members', label: 'Members at tables' },
  { key: 'settings', label: 'Settings' },
  { key: 'deliberations', label: 'Deliberation view', results: true },
  { key: 'ranking', label: 'Full ranking', results: true },
];

function AdminCoffeeChatsPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const tab = TABS.find(({ key }) => key === params.get('tab')) ?? TABS[0];
  const by = params.get('by') ?? 'average';
  const [setup, setSetup] = useState(null);
  const [results, setResults] = useState(null);
  const [slotId, setSlotId] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const next = await api.setup();
    setSetup(next);
    setSlotId((current) => current ?? next.sessions[0]?.slotId ?? null);
    setResults(next.settings.state === 'NOT_SET_UP' ? null : await api.results());
  }, []);
  useEffect(() => { load().catch((err) => setError(errorText(err))); }, [load]);

  /** Do one change, then show what the server has whether or not it worked. */
  const run = async (change) => {
    setBusy(true);
    setError('');
    try {
      await change();
    } catch (err) {
      setError(errorText(err));
    }
    await load().catch((err) => setError(errorText(err)));
    setBusy(false);
  };

  const go = (patch) => setParams({ ...Object.fromEntries(params), ...patch });
  const startLiveVote = (applicationIds) => run(async () => {
    const { session: started } = await liveVoteApi.launch({ phase: 'coffee', applicationIds });
    navigate(`/live-vote/${started.id}`);
  });

  if (!setup) return <div className="cv">{error ? <p role="alert" className="cv-error">{error}</p> : <p role="status">Loading coffee chats...</p>}</div>;
  const session = setup.sessions.find((item) => item.slotId === slotId);
  const { settings } = setup;

  let body;
  if (tab.key === 'settings') {
    body = <SettingsTab key={JSON.stringify(settings)} settings={settings} busy={busy} run={run} api={api} />;
  } else if (tab.results) {
    if (!results) body = <p className="cv-card">Turn on voting in Settings first.</p>;
    else if (!results.candidates) body = <ProgressTable progress={results.progress} />;
    else if (tab.key === 'deliberations') {
      body = <DeliberationTab results={results} by={by} busy={busy} onSort={(key) => go({ by: key })} onLiveVote={startLiveVote}
        onSpots={(spots) => run(() => api.saveSettings({ spots }))} onDiscuss={(id, include) => run(() => api.discuss(id, include))} />;
    } else {
      body = <RankingTab results={results} by={by} busy={busy} onSort={(key) => go({ by: key })} onDecide={(id, decision) => run(() => api.decide(id, decision))} />;
    }
  } else if (!session) {
    body = <p className="cv-card">There are no in-person coffee chat sessions this cycle. Create them under Interviews first.</p>;
  } else {
    const shared = { session, busy, run, api };
    body = (
      <div className="cv-stack">
        {setup.sessions.length > 1 && (
          <div role="group" aria-label="Session" className="cv-group">
            {setup.sessions.map((item) => (
              <button key={item.slotId} type="button" className="cv-btn cv-btn--small" aria-pressed={item.slotId === slotId} onClick={() => setSlotId(item.slotId)}>
                {item.title}, {formatWhen(item.startTime)}
              </button>
            ))}
          </div>
        )}
        {tab.key === 'pairs' ? <PairsTab {...shared} /> : <MembersTab {...shared} sessions={setup.sessions} members={setup.members} />}
      </div>
    );
  }

  return (
    <div className="cv cv-stack">
      <div><h1>Coffee chat voting</h1><p className="cv-muted">Pair candidates, seat members, and turn their votes into a starting point for deliberations.</p></div>
      <div role="tablist" aria-label="Coffee chat views" className="cv-tabs">
        {TABS.map(({ key, label }) => <button key={key} type="button" role="tab" aria-selected={tab.key === key} onClick={() => go({ tab: key })}>{label}</button>)}
      </div>
      {error && <p role="alert" className="cv-error">{error}</p>}
      {body}
    </div>
  );
}

export default function AdminCoffeeChats() {
  return <AccessControl allowedRoles={['ADMIN']}><AdminCoffeeChatsPage /></AccessControl>;
}
