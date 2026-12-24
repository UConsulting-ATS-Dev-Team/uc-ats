import { beforeEach, describe, expect, it } from 'vitest';
import {
  SIGN_IN_LIMITS, callerPlace, clearPlace, resetSignInLimiter, takeSignInAttempt,
} from './signInLimiter.js';

const { perPlace, perAddress, windowMs, maxKeys } = SIGN_IN_LIMITS;
const T = 1_800_000_000_000;

describe('takeSignInAttempt', () => {
  beforeEach(resetSignInLimiter);

  const fill = (email, place, n = perPlace) => {
    for (let i = 0; i < n; i += 1) expect(takeSignInAttempt(email, place, T)).toBe(0);
  };

  it('stops one place after its share and frees it when the window ends', () => {
    fill('a@x.com', 'p1');
    expect(takeSignInAttempt('a@x.com', 'p1', T + 1000)).toBe(windowMs / 1000 - 1);
    expect(takeSignInAttempt('a@x.com', 'p1', T + windowMs)).toBe(0);
  });

  it('does not hold it against another person on the same network', () => {
    fill('a@x.com', 'dorm');
    expect(takeSignInAttempt('b@x.com', 'dorm', T)).toBe(0);
  });

  it('stops one address being tried from many places', () => {
    for (let i = 0; i < perAddress; i += 1) expect(takeSignInAttempt('a@x.com', `p${i}`, T)).toBe(0);
    expect(takeSignInAttempt('a@x.com', 'fresh', T)).toBeGreaterThan(0);
  });

  it('counts case and the two UCLA spellings as one address', () => {
    fill('bruin@ucla.edu', 'p1');
    expect(takeSignInAttempt('Bruin@g.ucla.edu', 'p1', T)).toBeGreaterThan(0);
  });

  it('forgets typos once the person gets in', () => {
    fill('a@x.com', 'p1');
    clearPlace('a@x.com', 'p1');
    expect(takeSignInAttempt('a@x.com', 'p1', T)).toBe(0);
  });

  it('keeps working when flooded with made-up addresses', () => {
    for (let i = 0; i < maxKeys; i += 1) takeSignInAttempt(`${i}@x.com`, 'p', T);
    expect(takeSignInAttempt('real@x.com', 'p', T)).toBe(0);
  });

  it('copes with input that is not text', () => {
    expect(takeSignInAttempt({ a: 1 }, 'p', T)).toBe(0);
  });
});

describe('callerPlace', () => {
  it('reads the visitor behind the proxy, else the connection', () => {
    expect(callerPlace({ headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8' }, ip: '9.9.9.9' })).toBe('1.2.3.4');
    expect(callerPlace({ headers: {}, ip: '9.9.9.9' })).toBe('9.9.9.9');
  });
});
