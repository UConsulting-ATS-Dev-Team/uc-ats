import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import AccessControl from '../components/AccessControl';
import CandidateAvatar from '../components/CandidateAvatar';
import { DecisionSelect } from '../components/coffeeVotes/ResultsTabs';
import StarIcon from '../components/coffeeVotes/StarIcon';
import { VOTES, coffeeVotesApi as api, errorText, plural, rubricMax, rubricText, voteLabel } from '../utils/coffeeVotes';
import '../styles/CoffeeVotes.css';

// Every coffee chat vote for one candidate, once voting has closed. Admins, and
// members who voted on them. The resume score, cumulative total and decision
// come back only for admins.

const ORDER = VOTES.map(({ value }) => value);

function CandidatePage() {
  const { applicationId } = useParams();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setData(null);
    api.candidate(applicationId).then((next) => live && setData(next), (err) => live && setError(errorText(err)));
    return () => { live = false; };
  }, [applicationId]);

  const back = <button type="button" className="cv-link" onClick={() => navigate(-1)}>Back</button>;
  if (!data) return <div className="cv cv-stack"><div>{back}</div>{error ? <p role="alert" className="cv-error">{error}</p> : <p role="status">Loading votes...</p>}</div>;

  const { candidate, settings } = data;
  const decide = async (id, decision) => {
    try {
      await api.decide(id, decision);
      setData({ ...data, candidate: { ...candidate, decision } });
      setError('');
    } catch (err) {
      setError(errorText(err));
    }
  };
  const votes = candidate.votes.filter((entry) => entry.vote || entry.note || entry.starred || entry.tags.length > 0)
    .sort((a, b) => (ORDER.indexOf(a.vote) + 1 || 9) - (ORDER.indexOf(b.vote) + 1 || 9) || a.member.localeCompare(b.member));
  const stats = [
    ['Average vote', candidate.average?.toFixed(2) ?? '-', 'out of 4'],
    ['Total points', candidate.total, 'from coffee chats'],
    ...(candidate.cumulative === undefined ? [] : [['Cumulative total', candidate.cumulative.toFixed(1), `${candidate.resumeScore.toFixed(1)} from the resume round`]]),
    ['Members who voted', candidate.voters, VOTES.filter(({ value }) => candidate.counts[value]).map(({ value, label }) => `${candidate.counts[value]} ${label}`).join(', ')],
    ['Stood out', candidate.stars, `${candidate.stars === 1 ? 'member' : 'members'} gave a star`],
    ['Rubric total', candidate.rubricTotal?.toFixed(1) ?? '-', `out of ${rubricMax(settings.rubric)}`],
  ];

  return (
    <div className="cv cv-stack">
      <div>{back}</div>
      <div className="cv-row">
        <div className="cv-group" style={{ gap: 14 }}>
          <CandidateAvatar applicant={candidate} className="cv-avatar" fallbackClassName="cv-avatar" />
          <div><h1>{candidate.name}</h1><p className="cv-muted">{[candidate.major, candidate.year, candidate.pair && `Pair ${candidate.pair}`].filter(Boolean).join(', ')}</p></div>
        </div>
        {candidate.decision !== undefined && <label className="cv-group">Decision <DecisionSelect row={candidate} onDecide={decide} /></label>}
      </div>
      {error && <p role="alert" className="cv-error">{error}</p>}
      <section aria-label="Summary" className="cv-stats">
        {stats.map(([label, value, note]) => <div key={label} className="cv-card"><div className="cv-muted cv-small">{label}</div><div className="cv-stat">{value}</div><div className="cv-muted cv-small">{note}</div></div>)}
      </section>
      <div className="cv-split">
        <section className="cv-stack" style={{ gap: 10 }}>
          <h2>Every vote</h2>
          <div className="cv-scroll"><table className="cv-table">
            <thead><tr><th scope="col">Member</th><th scope="col">Vote</th><th scope="col">Tags and notes</th><th scope="col">Rubric</th><th scope="col">Stood out</th></tr></thead>
            <tbody>{votes.map((entry) => (
              <tr key={entry.memberId}><th scope="row">{entry.member}</th><td>{voteLabel(entry.vote)}</td>
                <td>{entry.tags.join(', ')}{entry.note && <div className="cv-muted cv-small">{entry.note}</div>}</td>
                <td>{rubricText(settings.rubric, entry.rubric)}{Object.keys(entry.rubric).length > 0 && <div className="cv-muted cv-small">{settings.rubric.map(({ key }) => entry.rubric[key] ?? '-').join(', ')}</div>}</td>
                <td>{entry.starred && <span role="img" aria-label="Yes"><StarIcon filled /></span>}</td></tr>
            ))}</tbody>
          </table></div>
          {settings.rubric.length > 0 && <p className="cv-muted cv-small">Rubric scores are in order: {settings.rubric.map(({ label }) => label.toLowerCase()).join(', ')}.</p>}
        </section>
        <aside className="cv-stack">
          <section className="cv-card"><h2>What members noticed</h2>
            {candidate.tags.length === 0 && <p className="cv-muted">No tags.</p>}
            {candidate.tags.map(({ tag, count }) => <div key={tag} className="cv-line"><span>{tag}</span><strong>{plural(count, 'member')}</strong></div>)}
          </section>
          <section className="cv-card"><h2>Rubric averages</h2>
            {candidate.traits.map(({ key, label, weight, average }) => <div key={key} className="cv-line"><span>{label}{weight > 1 && ` ×${weight}`}</span><strong>{average?.toFixed(1) ?? '-'}</strong></div>)}
          </section>
        </aside>
      </div>
    </div>
  );
}

export default function CoffeeChatCandidate() {
  return <AccessControl allowedRoles={['ADMIN', 'MEMBER']}><CandidatePage /></AccessControl>;
}
