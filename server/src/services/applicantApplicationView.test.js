import fs from 'node:fs';
import { describe, it, expect, vi } from 'vitest';
import { APPLICANT_FIELDS, toApplicantView } from './applicantApplicationView.js';

vi.mock('../prismaClient.js', () => ({ default: {} }));

const clientWith = (messages) => ({ decisionMessage: { findMany: vi.fn().mockResolvedValue(messages) } });
const row = (over) => ({ id: 'app-1', status: 'REJECTED', currentRound: '2', firstName: 'Joe', ...over });

describe('toApplicantView', () => {
  it('sends no field that records how the club is judging the application', async () => {
    const internal = {
      approved: false,
      resumeDecision: 'no',
      coffeeChatDecision: 'no',
      firstRoundDecision: 'no',
      finalRoundDecision: 'no',
      comments: [{ content: 'note' }],
      blindResumeUrl: '/x',
      rawResponses: {},
      responseID: 'r',
      supersededResponseIds: [],
      testFor: 't',
      candidateId: 'c',
      somethingAddedLater: 1,
    };
    const [view] = await toApplicantView([row(internal)], clientWith([]));
    for (const field of Object.keys(internal)) expect(view).not.toHaveProperty(field);
    expect(view.firstName).toBe('Joe');
  });

  it('lists only fields the application really has', () => {
    const schema = fs.readFileSync(new URL('../../prisma/schema.prisma', import.meta.url), 'utf8');
    const model = schema.match(/^model Application \{([\s\S]*?)^\}/m)[1];
    for (const field of APPLICANT_FIELDS.filter((f) => f !== 'locked')) {
      expect(model).toMatch(new RegExp(`^\\s+${field}\\s`, 'm'));
    }
  });

  it.each(['PENDING', 'EXCLUDED', 'QUEUED', 'SENDING', 'FAILED', 'UNCONFIRMED'])(
    'reads as under review while the decision email is %s',
    async (status) => {
      const [view] = await toApplicantView([row()], clientWith([{ applicationId: 'app-1', fromRound: '1', status }]));
      expect(view).toMatchObject({ status: 'UNDER_REVIEW', currentRound: '1' });
    }
  );

  it('shows the result once the email is sent', async () => {
    const [view] = await toApplicantView([row()], clientWith([{ applicationId: 'app-1', fromRound: '2', status: 'SENT' }]));
    expect(view).toMatchObject({ status: 'REJECTED', currentRound: '2' });
  });

  it('goes by the latest decision, not an earlier unsent one', async () => {
    const client = clientWith([
      { applicationId: 'app-1', fromRound: '2', status: 'SENT' },
      { applicationId: 'app-1', fromRound: '1', status: 'EXCLUDED' },
    ]);
    const [view] = await toApplicantView([row()], client);
    expect(view.status).toBe('REJECTED');
    expect(client.decisionMessage.findMany.mock.calls[0][0].orderBy).toEqual({ createdAt: 'desc' });
  });

  it('leaves an application with no decision email as stored', async () => {
    const [view] = await toApplicantView([row()], clientWith([]));
    expect(view.status).toBe('REJECTED');
  });

  it('does not query for nobody', async () => {
    const client = clientWith([]);
    expect(await toApplicantView([], client)).toEqual([]);
    expect(client.decisionMessage.findMany).not.toHaveBeenCalled();
  });
});
