// The Get to Know UC window members fill in availability for.
//
// Change these dates each quarter. Days are Los Angeles calendar days, both
// inclusive; times are Los Angeles wall-clock. The client reads this through
// GET /api/member/gtkuc-availability rather than keeping a copy.
import { localInputToUTC } from './timezoneUtils.js';

export const GTKUC_WINDOW = Object.freeze({
  firstDay: '2027-01-04',
  lastDay: '2027-01-11',
  dayStart: '09:00',
  dayEnd: '21:00',
  slotMinutes: 30,
});

const minutesOf = (time) => {
  const [hours, minutes] = time.split(':').map(Number);
  return hours * 60 + minutes;
};

/**
 * A datetime-local string as a slot start, or null when it is malformed,
 * outside the window, or off the grid. The last start is one slot before dayEnd.
 */
export function windowSlotStart(value, window = GTKUC_WINDOW) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const [day, time] = value.split('T');
  if (day < window.firstDay || day > window.lastDay) return null;
  const minutes = minutesOf(time);
  const open = minutesOf(window.dayStart);
  if (minutes < open || minutes + window.slotMinutes > minutesOf(window.dayEnd)) return null;
  if ((minutes - open) % window.slotMinutes !== 0) return null;
  return localInputToUTC(value);
}
