// Opening many Get to Know UC slots at once from the availability grid.
//
// Each selected time becomes an ordinary MeetingSlot, so booking, moving,
// cancelling, reminders and attendance all work on it unchanged.
import prisma from '../prismaClient.js';
import { GTKUC_WINDOW, windowSlotStart } from '../utils/gtkucWindow.js';

const MAX_CAPACITY = 10;
// How long a slot with no end time is taken to last.
const DEFAULT_MINUTES = 30;

export class AvailabilityError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'AvailabilityError';
    this.status = status;
  }
}

const endOf = (slot) =>
  slot.endTime ? new Date(slot.endTime) : new Date(new Date(slot.startTime).getTime() + DEFAULT_MINUTES * 60000);

/**
 * Create a slot for every start in `startTimes` (LA datetime-local strings).
 * Times that overlap a slot this member already has are skipped, so submitting
 * twice opens nothing twice. Returns { created, skipped }.
 */
export async function openAvailability({ memberId, location, capacity = 2, startTimes, now = new Date() }) {
  const place = typeof location === 'string' ? location.trim() : '';
  if (!place) throw new AvailabilityError(400, 'Add a location');
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_CAPACITY) {
    throw new AvailabilityError(400, `Spots per time must be between 1 and ${MAX_CAPACITY}`);
  }
  if (!Array.isArray(startTimes) || startTimes.length === 0) {
    throw new AvailabilityError(400, 'Pick at least one time');
  }

  const starts = [...new Set(startTimes)].map((value) => windowSlotStart(value));
  if (starts.some((start) => !start)) {
    throw new AvailabilityError(
      400,
      `Times must be between ${GTKUC_WINDOW.firstDay} and ${GTKUC_WINDOW.lastDay}, ${GTKUC_WINDOW.dayStart} to ${GTKUC_WINDOW.dayEnd}`
    );
  }
  if (starts.some((start) => start <= now)) {
    throw new AvailabilityError(400, 'One of those times has already passed. Refresh the page and try again.');
  }

  return prisma.$transaction(async (tx) => {
    // Serialises one member's submissions, so a double-click cannot get past
    // the overlap check below twice.
    const key = `gtkuc-availability:${memberId}`;
    await tx.$queryRaw`SELECT 1 AS locked FROM pg_advisory_xact_lock(hashtext(${key}))`;

    const existing = await tx.meetingSlot.findMany({
      where: { memberId },
      select: { startTime: true, endTime: true },
    });

    const rows = starts
      .map((startTime) => ({
        memberId,
        location: place,
        capacity,
        startTime,
        endTime: new Date(startTime.getTime() + GTKUC_WINDOW.slotMinutes * 60000),
      }))
      .filter((row) => !existing.some((slot) => row.startTime < endOf(slot) && new Date(slot.startTime) < row.endTime))
      .sort((a, b) => a.startTime - b.startTime);

    const created = rows.length ? await tx.meetingSlot.createManyAndReturn({ data: rows }) : [];
    return { created, skipped: starts.length - rows.length };
  });
}
