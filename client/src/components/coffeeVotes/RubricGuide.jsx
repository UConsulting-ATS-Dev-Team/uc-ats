import { rubricMax } from '../../utils/coffeeVotes';

/** What to ask for each trait and what a 1 and a 5 look like. Closed until wanted. */
export default function RubricGuide({ rubric }) {
  if (!rubric.some(({ ask, low, high }) => ask || low || high)) return null;
  return (
    <details className="cv-card cv-guide">
      <summary>Rubric guide: what to ask, and what a 1 and a 5 look like</summary>
      <div className="cv-scroll" style={{ marginTop: 12 }}>
        <table className="cv-table">
          <thead><tr><th scope="col">Trait</th><th scope="col">Ask</th><th scope="col">A 1 looks like</th><th scope="col">A 5 looks like</th><th scope="col" className="num">Weight</th></tr></thead>
          <tbody>{rubric.map(({ key, label, ask, low, high, weight = 1 }) => (
            <tr key={key}><th scope="row">{label}</th><td>{ask}</td><td>{low}</td><td>{high}</td><td className="num">×{weight}</td></tr>
          ))}</tbody>
        </table>
      </div>
      <p className="cv-muted" style={{ marginTop: 10 }}>A 3 is somewhere in between. Scores are multiplied by the weight and added up, out of {rubricMax(rubric)}. Write down one real example for each score.</p>
    </details>
  );
}
