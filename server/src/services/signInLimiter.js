// Slows down password guessing on POST /api/auth/login.
//
// Counted in this process's memory, which is enough while the API runs as one
// instance: a restart forgets the counts, and nothing needs a database change.
// If the API is ever scaled to several instances, move the counts to a shared
// store or each instance will allow the full number.
//
// Two counts per address:
// - from one place, tight: stops somebody working through a password list;
// - from everywhere, loose: stops the same thing spread over many machines. It
//   is loose because a stranger can run it up against somebody else's address.
//   That person can still use Google, or reset their password, which clears it.
//
// There is no count per place alone. A dorm or campus network shares one
// address, so one person's typos would lock out everybody on it.

import { emailIdentityKey } from '../utils/mailingListImport.js';

export const SIGN_IN_LIMITS = Object.freeze({
  windowMs: 15 * 60 * 1000,
  perPlace: 10,
  perAddress: 50,
  maxKeys: 20_000,
});

const attempts = new Map();

/**
 * Where a request came from, for telling callers apart. The site reaches the
 * API through a proxy, so req.ip can be the proxy's address for everybody. A
 * caller who skips the site can forge this header, which is why it only ever
 * narrows a count and the per-address one does not use it.
 */
export const callerPlace = (req) =>
  String(req.headers?.['x-forwarded-for'] || '').split(',')[0].trim().slice(0, 64) || req.ip || 'unknown';

const keysFor = (email, place) => {
  const address = emailIdentityKey(email);
  return { place: `${address}|${place}`, address };
};

const recent = (key, now) => (attempts.get(key) || []).filter((at) => at > now - SIGN_IN_LIMITS.windowMs);

// Written so the map stays ordered by latest attempt: whatever is at the front
// has waited longest, and finding room never means scanning the whole map.
function record(key, times, now) {
  attempts.delete(key);
  attempts.set(key, times);
  for (const oldest of attempts.keys()) {
    if (attempts.size <= SIGN_IN_LIMITS.maxKeys && recent(oldest, now).length > 0) break;
    attempts.delete(oldest);
  }
}

/**
 * Count one sign-in attempt. Returns 0 to go ahead, or how many seconds to wait.
 *
 * Counted before the password is checked, not after: checks are slow and queue
 * up, so a burst sent at once would otherwise all get in under the limit.
 */
export function takeSignInAttempt(email, place, now = Date.now()) {
  const keys = keysFor(email, place);
  const checks = [
    [keys.place, SIGN_IN_LIMITS.perPlace],
    [keys.address, SIGN_IN_LIMITS.perAddress],
  ].map(([key, limit]) => ({ key, limit, times: recent(key, now) }));

  const full = checks.filter(({ times, limit }) => times.length >= limit);
  if (full.length > 0) {
    // Refused attempts are not counted, so the wait really does end.
    const until = Math.max(...full.map(({ times, limit }) => times[times.length - limit] + SIGN_IN_LIMITS.windowMs));
    return Math.max(1, Math.ceil((until - now) / 1000));
  }

  for (const { key, times } of checks) record(key, [...times, now], now);
  return 0;
}

/** The person got in: forget their typos from this place. */
export function clearPlace(email, place) {
  attempts.delete(keysFor(email, place).place);
}

/** The person proved the mailbox by resetting their password: forget everything. */
export function clearAddress(email) {
  const { address } = keysFor(email, '');
  for (const key of attempts.keys()) {
    if (key === address || key.startsWith(`${address}|`)) attempts.delete(key);
  }
}

/** Tests only. */
export const resetSignInLimiter = () => attempts.clear();
