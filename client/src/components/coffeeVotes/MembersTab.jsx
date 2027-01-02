import { plural } from '../../utils/coffeeVotes';

const SEATS = 2;
const overlaps = (a, b) => new Date(a.startTime) < new Date(b.endTime) && new Date(b.startTime) < new Date(a.endTime);

/** Every active member, by whether they can take a seat in this session. */
export function groupMembers(session, sessions, members) {
  const here = new Map(session.members.map((entry) => [entry.userId, entry]));
  const clash = new Map(sessions
    .filter((other) => other.slotId !== session.slotId && overlaps(session, other))
    .flatMap((other) => other.members.map((entry) => [entry.userId, other.title])));
  const rows = members.map((member) => ({ ...member, seat: here.get(member.id) ?? null, clash: clash.get(member.id) ?? null }));
  return {
    signedUp: rows.filter((row) => row.seat && !row.clash),
    busy: rows.filter((row) => row.clash),
    others: rows.filter((row) => !row.seat && !row.clash),
  };
}

/** Two members at each table for the whole session. */
export default function MembersTab({ session, sessions, members, busy, run, api }) {
  const groups = groupMembers(session, sessions, members);
  const nameOf = new Map(members.map((member) => [member.id, member.name ?? member.fullName]));
  const at = (table) => session.members.filter((entry) => entry.tableNumber === table);
  const tables = Array.from({ length: session.tables }, (_, i) => i + 1);
  const openSeats = tables.reduce((n, table) => n + Math.max(0, SEATS - at(table).length), 0);
  const stray = session.members.filter((entry) => entry.tableNumber > session.tables);
  const waiting = session.members.filter((entry) => !entry.tableNumber);

  const seat = (table, current, userId) => run(async () => {
    if (userId) {
      const existing = session.members.find((entry) => entry.userId === userId);
      const assignmentId = existing?.assignmentId ?? (await api.addMember(session.slotId, userId)).id;
      await api.setTable(assignmentId, table);
    }
    if (current) await api.setTable(current.assignmentId, null);
  });

  const options = (rows, label, table) => rows.length > 0 && (
    <optgroup label={label}>{rows.map((row) => (
      <option key={row.id} value={row.id}>{row.fullName}{row.seat?.tableNumber && row.seat.tableNumber !== table ? ` (table ${row.seat.tableNumber})` : ''}</option>
    ))}</optgroup>
  );
  const picker = (table, index) => {
    const current = at(table)[index] ?? null;
    return (
      <select className="cv-field" style={{ width: '100%' }} aria-label={`Table ${table}, member ${index + 1}`} disabled={busy} value={current?.userId ?? ''}
        onChange={(event) => seat(table, current, event.target.value)}>
        <option value="">Open seat</option>
        {current && !nameOf.has(current.userId) && <option value={current.userId}>{current.name}</option>}
        {options(groups.signedUp, 'On this session', table)}
        {options(groups.others, 'Not on this session', table)}
        {options(groups.busy, 'On another session at this time', table)}
      </select>
    );
  };

  if (session.tables === 0) return <p className="cv-card">Pair the candidates first. The number of tables comes from the pairs.</p>;
  return (
    <div className="cv-stack">
      <div className="cv-bar">
        <strong role="status">{openSeats === 0 ? 'Every table has two members' : `${plural(openSeats, 'open seat')} at ${plural(session.tables, 'table')}`}</strong>
        <p>Members stay at the same table all session. Choosing someone who is not on this session adds them to it and emails them.</p>
      </div>
      <div className="cv-split">
        <div className="cv-scroll">
          <table className="cv-table">
            <thead><tr><th scope="col">Table</th><th scope="col">Member 1</th><th scope="col">Member 2</th></tr></thead>
            <tbody>
              {tables.map((table) => (
                <tr key={table}>
                  <th scope="row">{table}</th><td>{picker(table, 0)}</td>
                  <td>{picker(table, 1)}{at(table).length > SEATS && <div className="cv-small cv-muted">Also here: {at(table).slice(SEATS).map((entry) => entry.name).join(', ')}</div>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <aside className="cv-card">
          <h2>Without a table ({waiting.length + stray.length})</h2>
          {waiting.length + stray.length === 0 && <p className="cv-muted cv-small">Everyone on this session has a table.</p>}
          {waiting.map((entry) => <div key={entry.assignmentId} className="cv-line">{entry.name}</div>)}
          {stray.map((entry) => <div key={entry.assignmentId} className="cv-line"><span>{entry.name}</span><span className="cv-muted cv-small">table {entry.tableNumber} does not exist</span></div>)}
        </aside>
      </div>
    </div>
  );
}
