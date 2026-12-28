// Matching an event form's answers to candidate fields by question title.
//
// Event forms have no question-id map, so before this the sync always fell
// back to guessing names from the answers, and first sign-ups were created
// with the wrong first and last names (ATS ticket PROJ-025). These pin the
// title matching that replaces the guess, using the real event configs.
import { describe, it, expect } from 'vitest';
import { buildQuestionTitleMap, transformEventFormResponse } from './eventDataMapper.js';

const text = (value) => ({ textAnswers: { answers: [{ value }] } });

const response = (answers, extra = {}) => ({
  responseId: 'resp-1',
  createTime: '2027-01-08T18:00:00.000Z',
  answers,
  ...extra
});

describe('buildQuestionTitleMap', () => {
  it('maps each question id to its title and skips items that are not questions', () => {
    const items = [
      { title: 'First Name', questionItem: { question: { questionId: 'q1' } } },
      { title: 'Welcome!', textItem: {} },
      { title: 'Last Name', questionItem: { question: { questionId: 'q2' } } }
    ];
    expect(buildQuestionTitleMap(items)).toEqual({ q1: 'First Name', q2: 'Last Name' });
  });

  it('gives an empty map for no items', () => {
    expect(buildQuestionTitleMap(undefined)).toEqual({});
  });
});

describe('transformEventFormResponse', () => {
  it('reads names from the name questions, not from other short answers', () => {
    const titles = {
      a: 'Email Address',
      b: 'First Name',
      c: 'Last Name',
      d: 'UCLA ID',
      e: 'Year',
      f: 'Major'
    };
    const record = transformEventFormResponse(
      response({
        a: text('jordan@g.ucla.edu'),
        b: text('Jordan'),
        c: text('Rivera-Santos'),
        d: text('405-123-456'),
        e: text('Freshman'),
        f: text('Econ')
      }),
      'rsvp',
      'event-1',
      titles
    );

    expect(record).toMatchObject({
      email: 'jordan@g.ucla.edu',
      firstName: 'Jordan',
      lastName: 'Rivera-Santos',
      studentId: '405123456'
    });
  });

  it('splits a single full-name question', () => {
    const record = transformEventFormResponse(
      response({ a: text('Mai Lin Tran'), b: text('mai@g.ucla.edu'), c: text('405000111') }),
      'attendance',
      'event-1',
      { a: 'Full Name (First and Last)', b: 'UCLA Email', c: 'UID' }
    );
    expect(record).toMatchObject({ firstName: 'Mai', lastName: 'Lin Tran', studentId: '405000111' });
    expect(record).not.toHaveProperty('fullName');
  });

  it('does not let a longer question that mentions a name or "first" fill the name', () => {
    const record = transformEventFormResponse(
      response({
        a: text('Sam Okafor'),
        b: text('sam@g.ucla.edu'),
        c: text('Priya Shah'),
        d: text('Yes')
      }),
      'rsvp',
      'event-1',
      {
        a: 'Name',
        b: 'Email',
        c: 'Who referred you to this event? (their name)',
        d: 'Is this your first UC event?'
      }
    );
    expect(record).toMatchObject({ firstName: 'Sam', lastName: 'Okafor', email: 'sam@g.ucla.edu' });
  });

  it('uses the collected respondent email when the form has no email question', () => {
    const record = transformEventFormResponse(
      response({ a: text('Ana'), b: text('Ruiz') }, { respondentEmail: 'ana@g.ucla.edu' }),
      'member-rsvp',
      'event-1',
      { a: 'First name', b: 'Last name' }
    );
    expect(record).toMatchObject({ email: 'ana@g.ucla.edu', firstName: 'Ana', lastName: 'Ruiz' });
  });

  it('throws without titles, so the sync falls back to its old guess', () => {
    expect(() => transformEventFormResponse(response({ a: text('x') }), 'rsvp', 'event-1', {}))
      .toThrow(/question titles/);
  });

  it('throws when no question identifies the person', () => {
    expect(() =>
      transformEventFormResponse(response({ a: text('Jordan') }), 'rsvp', 'event-1', { a: 'First Name' })
    ).toThrow(/email or student ID/);
  });
});
