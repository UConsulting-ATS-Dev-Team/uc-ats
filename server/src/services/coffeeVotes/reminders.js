// The two coffee chat voting reminders: one to everybody when the last session
// ends, and one an hour before voting closes to members still missing votes.
//
// Every server on the database runs this cron, so a batch is claimed on the
// settings row before anything is sent and only the server whose claim lands
// sends it. A server that dies mid-batch leaves the rest unsent: two copies to
// everyone is worse than a missed nudge, and the dashboard still shows it.

import prisma from '../../prismaClient.js';
import config from '../../config.js';
import { sendCoffeeVoteReminder } from '../emailNotifications.js';
import { loadProgress, votingState } from './voting.js';

const HOUR = 60 * 60 * 1000;
// An event that ended longer ago than this gets no "it just ended" email, such
// as when voting is set up after the fact.
const END_LOOKBACK_MS = 6 * HOUR;

/** Which reminders are due: 'end', 'final', both, or neither. */
export function dueReminders(voting, lastEnd, now) {
  if (votingState(voting, now) !== 'OPEN' || !voting.remindersEnabled) return [];
  const due = [];
  const sinceEnd = lastEnd ? now - new Date(lastEnd) : -1;
  if (!voting.endReminderSentAt && sinceEnd >= 0 && sinceEnd <= END_LOOKBACK_MS) due.push('end');
  if (!voting.finalReminderSentAt && voting.closesAt && new Date(voting.closesAt) - now <= HOUR) due.push('final');
  return due;
}

const CLAIM = { end: 'endReminderSentAt', final: 'finalReminderSentAt' };

/** One cron tick. Returns how many emails went out. */
export async function sendDueVoteReminders(now = new Date(), client = prisma) {
  let sent = 0;
  for (const voting of await client.coffeeChatVoting.findMany({ where: { closedAt: null, remindersEnabled: true } })) {
    const last = await client.interviewSlot.findFirst({
      where: { interview: { cycleId: voting.cycleId, interviewType: 'COFFEE_CHAT', isVirtual: false, status: { not: 'CANCELLED' } } },
      orderBy: { endTime: 'desc' },
      select: { endTime: true },
    });
    const due = dueReminders(voting, last?.endTime, now);
    for (const kind of due) {
      const { count } = await client.coffeeChatVoting.updateMany({
        where: { cycleId: voting.cycleId, [CLAIM[kind]]: null }, data: { [CLAIM[kind]]: now },
      });
      if (count === 0) continue;
      // Both at once means voting closes within the hour of the event ending.
      if (kind === 'final' && due.includes('end')) continue;
      const people = (await loadProgress(client, voting.cycleId, voting)).filter((person) => kind === 'end' || person.missing > 0);
      for (const person of people) {
        const result = await sendCoffeeVoteReminder(person.email, person.name, {
          missing: person.missing, starsLeft: person.starsLeft, closesAt: voting.closesAt, url: `${config.clientUrl}/coffee-chat-voting?view=review`,
        });
        if (result?.success) sent += 1;
      }
    }
  }
  return sent;
}
