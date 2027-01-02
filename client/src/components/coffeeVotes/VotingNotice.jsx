import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { coffeeVotesApi, formatWhen, plural } from '../../utils/coffeeVotes';
import '../../styles/CoffeeVotes.css';

/** The nudge on a member's Dashboard and My Interviews. Shows nothing unless voting is open and they are on a session. */
export default function VotingNotice() {
  const [status, setStatus] = useState(null);
  useEffect(() => {
    let live = true;
    // A page must not fail because its reminder did.
    coffeeVotesApi.status().then((next) => live && setStatus(next), () => {});
    return () => { live = false; };
  }, []);
  if (status?.state !== 'OPEN' || !status.sessions) return null;

  const { missing, met, starsLeft, closesAt } = status;
  return (
    <section aria-label="Coffee chat voting" className="cv cv-row cv-bar" style={{ marginBottom: 24 }}>
      <div>
        <h2>{met === 0 ? 'Vote on the candidates at your coffee chat' : `Review your coffee chat votes${closesAt ? ` by ${formatWhen(closesAt)}` : ''}`}</h2>
        <p>{met === 0 ? 'Pick your table number to get started.' : `${missing === 0 ? 'Every candidate has your vote' : `${plural(missing, 'candidate')} still ${missing === 1 ? 'needs' : 'need'} your vote`}, and you have ${plural(starsLeft, 'star')} left.`}</p>
      </div>
      <Link className="cv-btn cv-btn--primary" to={met === 0 ? '/coffee-chat-voting' : '/coffee-chat-voting?view=review'}>{met === 0 ? 'Open voting' : 'Review my votes'}</Link>
    </section>
  );
}
