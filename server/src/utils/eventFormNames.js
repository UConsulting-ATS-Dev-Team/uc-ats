// The respondent's first and last name on an event form, found by what each
// question asks. Answers alone cannot say: "Kim" and "Alexander" do not reveal
// which is the first name, and "Computer Science" looks like a full name.

// Names somebody other than the person filling in the form.
const SOMEONE_ELSE = /\b(emergency|friends?|guests?|plus one|refer\w*|company|organi[sz]ation|club|parents?|guardian|event|members?|file|school|major|who|whose)\b/;

/** 'first' | 'last' | 'full' | null, for one question's title. */
export function nameQuestionKind(title) {
  const text = String(title || '').toLowerCase().replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!text || SOMEONE_ELSE.test(text)) return null;
  if (text === 'first') return 'first';
  if (text === 'last') return 'last';
  if (/\bsurname\b/.test(text)) return 'last';
  if (/\b(firstname|forename)\b/.test(text)) return 'first';
  if (/\blastname\b/.test(text)) return 'last';
  if (!/\bnames?\b/.test(text)) return null;

  const first = /\b(first|given)\b/.test(text);
  const last = /\b(last|family)\b/.test(text);
  if (first && !last) return 'first';
  if (last && !first) return 'last';
  return 'full'; // "Name", "Full name", "First and last name"
}

/** Every question on a form as { id, title }, in form order. */
export function formQuestions(items) {
  return (items || []).flatMap((item) => {
    const id = item.questionItem?.question?.questionId;
    return id ? [{ id, title: item.title }] : [];
  });
}

function splitFullName(name) {
  // "Kim, Alexander"
  const [beforeComma, afterComma] = name.split(',').map((part) => part.trim());
  if (beforeComma && afterComma) return { firstName: afterComma, lastName: beforeComma };
  const [firstName, ...rest] = name.replace(/,/g, ' ').trim().split(/\s+/);
  return { firstName, lastName: rest.join(' ') };
}

/**
 * { firstName, lastName } from one response, or {} when no question asks for a
 * name. Nothing is guessed: a wrong name on a new candidate is never corrected
 * later, because an application only fills in fields that are empty.
 *
 * @param {{id: string, title: string}[]} questions - from formQuestions
 * @param {(questionId: string) => string|null} answerTo
 */
export function respondentName(questions, answerTo) {
  const answers = {};
  for (const { id, title } of questions || []) {
    const kind = nameQuestionKind(title);
    const value = kind && String(answerTo(id) ?? '').trim();
    if (value && !answers[kind]) answers[kind] = value; // the first one asked wins
  }
  if (answers.first && answers.last) return { firstName: answers.first, lastName: answers.last };
  if (answers.full) return splitFullName(answers.full);
  // Only a "First name" box, which people often fill with their whole name.
  if (answers.first) return splitFullName(answers.first);
  return {};
}
