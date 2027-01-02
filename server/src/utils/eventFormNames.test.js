import { describe, it, expect } from 'vitest';
import { nameQuestionKind, formQuestions } from './eventFormNames.js';
import { createDynamicEventMapping } from './eventDataMapper.js';

/** Maps a form given as [title, answer] pairs. */
function map(pairs) {
  const items = pairs.map(([title], i) => ({ title, questionItem: { question: { questionId: `q${i}` } } }));
  const answers = Object.fromEntries(
    pairs.map(([, value], i) => [`q${i}`, { textAnswers: { answers: [{ value }] } }]).reverse()
  );
  const { firstName, lastName, studentId, email } = createDynamicEventMapping(
    { responseId: 'r', createTime: '2026-10-08T18:00:00Z', answers }, 'event-1', 'rsvp', formQuestions(items)
  );
  return { firstName, lastName, studentId, email };
}

describe('nameQuestionKind', () => {
  it.each([
    ['First Name', 'first'], ['What is your first name?', 'first'], ['Given name', 'first'], ['First', 'first'],
    ['Last Name *', 'last'], ['Surname', 'last'], ['Family name', 'last'],
    ['Name', 'full'], ['Full Name', 'full'], ['Name (First & Last)', 'full'], ['First and Last Name', 'full'],
    ['Emergency contact name', null], ["Friend's name", null], ['Who referred you? (name)', null],
    ['Major', null], ['Email', null], ['Is this your first event?', null], ['', null], [undefined, null]
  ])('%s -> %s', (title, kind) => expect(nameQuestionKind(title)).toBe(kind));
});

describe('the name on a response', () => {
  it('keeps a first name longer than the last name', () => {
    expect(map([['First Name', 'Alexander'], ['Last Name', 'Kim']]))
      .toMatchObject({ firstName: 'Alexander', lastName: 'Kim' });
  });

  it('does not take a major for a name', () => {
    expect(map([['Major', 'Computer Science'], ['Name', 'Jordan Rivera']]))
      .toMatchObject({ firstName: 'Jordan', lastName: 'Rivera' });
  });

  it('keeps accents and reads "Last, First"', () => {
    expect(map([['Full name', 'José Núñez García']])).toMatchObject({ firstName: 'José', lastName: 'Núñez García' });
    expect(map([['Name (Last, First)', 'Kim, Alexander']])).toMatchObject({ firstName: 'Alexander', lastName: 'Kim' });
  });

  it('is left out, not guessed, when no question asks for it', () => {
    expect(map([['Major', 'Computer Science'], ['UID', '405 123 456'], ['Email', 'a@ucla.edu']]))
      .toEqual({ firstName: undefined, lastName: undefined, studentId: '405123456', email: 'a@ucla.edu' });
  });
});
