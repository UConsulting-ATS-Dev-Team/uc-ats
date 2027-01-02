// Laying out the Get to Know UC availability grid. The window itself comes from
// the server (GET /member/gtkuc-availability); everything here is Los Angeles
// wall-clock, written the way a datetime-local input writes it.

const LA = 'America/Los_Angeles';

const pad = (n) => String(n).padStart(2, '0');

const minutesOf = (time) => {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
};

/** Every day of the window, as YYYY-MM-DD. */
export const windowDays = ({ firstDay, lastDay }) => {
  const days = [];
  // Noon UTC, so stepping a day at a time never crosses a date line.
  const day = new Date(`${firstDay}T12:00:00Z`);
  const last = new Date(`${lastDay}T12:00:00Z`);
  while (day <= last) {
    days.push(day.toISOString().slice(0, 10));
    day.setUTCDate(day.getUTCDate() + 1);
  }
  return days;
};

/** Every slot start in a day, as HH:mm. */
export const windowTimes = ({ dayStart, dayEnd, slotMinutes }) => {
  const times = [];
  for (let m = minutesOf(dayStart); m + slotMinutes <= minutesOf(dayEnd); m += slotMinutes) {
    times.push(`${pad(Math.floor(m / 60))}:${pad(m % 60)}`);
  }
  return times;
};

/** An instant as the LA datetime-local string for it. */
export const laLocal = (date) => {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: LA, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(date));
  const part = (type) => parts.find((p) => p.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}`;
};

export const dayLabel = (day, options = { weekday: 'short', month: 'short', day: 'numeric' }) =>
  new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' });

export const timeLabel = (time) => {
  const [hours, minutes] = time.split(':').map(Number);
  return `${hours % 12 || 12}:${pad(minutes)} ${hours < 12 ? 'AM' : 'PM'}`;
};

/** The member's slot covering a grid cell, if they have one. */
export const slotAt = (slots, cell, slotMinutes) => {
  const end = laLocalPlus(cell, slotMinutes);
  return slots.find((slot) => {
    const start = laLocal(slot.startTime);
    const finish = slot.endTime ? laLocal(slot.endTime) : laLocalPlus(start, 30);
    return start < end && cell < finish;
  });
};

const laLocalPlus = (local, minutes) =>
  new Date(new Date(`${local}:00Z`).getTime() + minutes * 60000).toISOString().slice(0, 16);

/** Slots grouped by the LA day they start on, in order: [{ day, count }]. */
export const daysWithSlots = (slots) => {
  const counts = new Map();
  slots.forEach((slot) => {
    const day = laLocal(slot.startTime).slice(0, 10);
    counts.set(day, (counts.get(day) || 0) + 1);
  });
  return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([day, count]) => ({ day, count }));
};
