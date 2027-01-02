import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import AdminCoffeeChats from './AdminCoffeeChats';
import { groupMembers } from '../components/coffeeVotes/MembersTab';
import apiClient from '../utils/api';

vi.mock('../components/AccessControl', () => ({ default: ({ children }) => children }));
vi.mock('../utils/api', () => ({ default: { get: vi.fn(), put: vi.fn(), post: vi.fn(), patch: vi.fn() } }));

const settings = { state: 'OPEN', starsPerMember: 3, spots: 1, rounds: 7, closesAt: null, closedAt: null, tags: ['Curious'], rubric: [], remindersEnabled: true };
const session = (slotId, start, end, members, extra = {}) => ({ slotId, title: slotId, startTime: `2027-01-15T${start}:00Z`, endTime: `2027-01-15T${end}:00Z`, tables: 1, pairs: [], unpaired: [], members, ...extra });
const candidate = (id, total) => ({
  applicationId: id, name: `Person ${id}`, average: total / 10, total, cumulative: total + 10, resumeScore: 10, voters: 10, stars: 0, rubricTotal: null, tieBreak: null, decision: null,
  counts: { YES: 5, MAYBE_YES: 5, MAYBE_NO: 0, NO: 0 },
});
let setup; let results;
beforeEach(() => {
  vi.clearAllMocks();
  for (const method of ['put', 'post', 'patch']) apiClient[method].mockResolvedValue({ id: 'new' });
  setup = {
    settings, members: [{ id: 'm1', fullName: 'Ada' }, { id: 'm2', fullName: 'Ben' }],
    sessions: [session('am', '17:00', '19:00', [{ assignmentId: 'x1', userId: 'm1', name: 'Ada', tableNumber: null }], {
      pairs: [{ label: '1A', number: 1, up: true, name: '1↑', candidates: [{ applicationId: 'a', signupId: 'sa', name: 'Person a' }] }],
    })],
  };
  results = { settings, progress: [{ userId: 'm1', name: 'Ada', met: 4, missing: 2, starsLeft: 1 }], candidates: null };
  apiClient.get.mockImplementation(async (path) => structuredClone(path.endsWith('/setup') ? setup : results));
});
const open = (tab) => render(<MemoryRouter initialEntries={[`/admin/coffee-chats?tab=${tab}`]}><AdminCoffeeChats /></MemoryRouter>);

describe('AdminCoffeeChats', () => {
  it('moves a no-show out of their pair', async () => {
    open('pairs');
    await userEvent.selectOptions(await screen.findByLabelText('Pair for Person a'), '');
    expect(apiClient.patch).toHaveBeenCalledWith('/admin/interviews/slot-signups/sa/group', { groupLabel: null });
  });

  it('seats a member, adding them to the session first when they are not on it', async () => {
    open('members');
    await userEvent.selectOptions(await screen.findByLabelText('Table 1, member 1'), 'm1');
    await waitFor(() => expect(apiClient.put).toHaveBeenCalledWith('/coffee-votes/tables/x1', { tableNumber: 1 }));
    expect(apiClient.post).not.toHaveBeenCalled();
    await userEvent.selectOptions(await screen.findByLabelText('Table 1, member 2'), 'm2');
    await waitFor(() => expect(apiClient.put).toHaveBeenLastCalledWith('/coffee-votes/tables/new', { tableNumber: 1 }));
    expect(apiClient.post).toHaveBeenCalledWith('/admin/interviews/slots/am/interviewers', { userId: 'm2' });
  });

  it('shows only who has finished while voting is open', async () => {
    open('ranking');
    expect(await screen.findByText('Results are hidden until voting closes.')).toBeInTheDocument();
    expect(screen.getByRole('row', { name: /Ada 4 2 1/ })).toBeInTheDocument();
  });

  it('asks before closing voting', async () => {
    open('settings');
    await userEvent.click(await screen.findByRole('button', { name: 'Close voting now' }));
    expect(apiClient.post).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Close voting' }));
    expect(apiClient.post).toHaveBeenCalledWith('/coffee-votes/close', {});
  });

  it('fills the rubric in from pasted spreadsheet rows, weights included', async () => {
    open('settings');
    await userEvent.click(await screen.findByRole('button', { name: 'Paste from a spreadsheet' }));
    await userEvent.click(screen.getByLabelText(/Copy the rows/));
    await userEvent.paste('Trait\tAsk\tA 1 looks like\tA 5 looks like\tWeight\tClose calls\nListening\tWhat did you hear?\tInterrupts\tBuilds on it\t×6\tyes\nFocus\t\t\t\t4');
    expect(screen.getByText('Rubric, out of 50')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Save settings' }));
    expect(apiClient.put.mock.calls[0][1].rubric).toEqual([
      { label: 'Listening', ask: 'What did you hear?', low: 'Interrupts', high: 'Builds on it', weight: 6, tieBreak: true },
      { label: 'Focus', ask: '', low: '', high: '', weight: 4, tieBreak: false },
    ]);
  });

  it('ranks, splits and starts a live vote on the discuss list', async () => {
    const people = [40, 35, 30, 25, 20, 15].map((total, i) => candidate(String(i + 1), total));
    results = { settings: { ...settings, state: 'CLOSED' }, discussion: { 6: true }, candidates: people };
    apiClient.post.mockResolvedValue({ session: { id: 'live1' } });
    open('deliberations');
    const discuss = within(await screen.findByRole('region', { name: 'To discuss' }));
    expect(discuss.getAllByRole('link').map((link) => link.textContent)).toEqual(['Person 1', 'Person 2', 'Person 3', 'Person 4', 'Person 6']);
    await userEvent.click(screen.getByRole('button', { name: 'Start live vote on these 5' }));
    expect(apiClient.post).toHaveBeenCalledWith('/live-votes', { phase: 'coffee', applicationIds: ['1', '2', '3', '4', '6'] });
  });

  it('saves a decision as the coffee chat round decision', async () => {
    results = { settings: { ...settings, state: 'CLOSED' }, discussion: {}, candidates: [candidate('1', 40)] };
    open('ranking');
    await userEvent.selectOptions(await screen.findByLabelText('Decision for Person 1'), 'yes');
    expect(apiClient.post).toHaveBeenCalledWith('/admin/save-decision', { candidateId: '1', decision: 'yes', phase: 'coffee' });
  });
});

it('sorts members by whether this session works for them', () => {
  const seat = (userId) => ({ assignmentId: userId, userId, name: userId, tableNumber: null });
  const sessions = [session('am', '17:00', '19:00', [seat('here'), seat('both')]), session('same', '18:00', '20:00', [seat('both'), seat('away')]), session('later', '19:00', '21:00', [seat('later')])];
  const members = ['here', 'both', 'away', 'later'].map((id) => ({ id, fullName: id }));
  const groups = groupMembers(sessions[0], sessions, members);
  expect(Object.fromEntries(Object.entries(groups).map(([key, rows]) => [key, rows.map((row) => row.id)]))).toEqual({ signedUp: ['here'], busy: ['both', 'away'], others: ['later'] });
});
