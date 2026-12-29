import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import CoffeeChatVoting, { currentSession } from './CoffeeChatVoting';
import apiClient from '../utils/api';

vi.mock('../components/AccessControl', () => ({ default: ({ children }) => children }));
vi.mock('../utils/api', () => ({ default: { get: vi.fn(), put: vi.fn(async () => ({})), post: vi.fn(), patch: vi.fn() } }));

const person = (id) => ({ applicationId: id, name: `Person ${id}`, firstName: 'Person', lastName: id, major: 'Economics', year: '2029', headshotUrl: null });
const pair = (label, ...ids) => ({ label, number: Number(label[0]), up: label[1] === 'A', name: `${label[0]}${label[1] === 'A' ? '↑' : '↓'}`, candidates: ids.map(person) });
let mine;
beforeEach(() => {
  vi.clearAllMocks();
  apiClient.put.mockResolvedValue({});
  sessionStorage.clear();
  mine = {
    settings: { state: 'OPEN', starsPerMember: 1, closesAt: null, tags: ['Curious'], rubric: [{ key: 'communication', label: 'Communication' }] },
    sessions: [{
      slotId: 's1', title: 'Morning', startTime: '2027-01-15T17:00:00Z', endTime: '2027-01-15T19:00:00Z', tableNumber: 1, tables: 2,
      schedule: { 1: [['1A', '1B'], ['2A', '2B']], 2: [['2A', '2B'], ['1A', '1B']] },
      pairs: [pair('1A', 'a', 'b'), pair('1B', 'c', 'd'), pair('2A', 'e', 'f'), pair('2B', 'g')], unpaired: [],
    }],
    votes: {},
  };
  apiClient.get.mockImplementation(async () => structuredClone(mine));
});
const open = (path = '/coffee-chat-voting') => render(<MemoryRouter initialEntries={[path]}><CoffeeChatVoting /></MemoryRouter>);
const card = async (id) => within(await screen.findByRole('region', { name: `Person ${id}` }));

describe('CoffeeChatVoting', () => {
  it('fills the table with the pairs due each round', async () => {
    open();
    await card('a');
    expect(screen.queryByRole('region', { name: 'Person e' })).toBeNull();
    await userEvent.click(screen.getAllByRole('button', { name: 'Next round' })[0]);
    await card('g');
    expect(screen.queryByRole('region', { name: 'Person a' })).toBeNull();
    expect(screen.getByText('Round 2 of 2')).toBeInTheDocument();
  });

  it('saves each tap as it happens, sending only what changed', async () => {
    open();
    await userEvent.click((await card('a')).getByRole('button', { name: 'Maybe-Yes' }));
    await userEvent.click((await card('a')).getByRole('button', { name: 'Curious' }));
    await waitFor(() => expect(apiClient.put.mock.calls).toEqual([
      ['/coffee-votes/votes/a', { vote: 'MAYBE_YES' }], ['/coffee-votes/votes/a', { tags: ['Curious'] }]]));
    expect((await card('a')).getByRole('button', { name: 'Maybe-Yes' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('turns off every other star once they are used up', async () => {
    open();
    await userEvent.click((await card('a')).getByRole('button', { name: 'Stood out' }));
    expect((await card('b')).getByRole('button', { name: 'Stood out' })).toBeDisabled();
    expect((await card('a')).getByRole('button', { name: 'Stood out' })).toBeEnabled();
  });

  it('says so and puts the screen back when a save is refused', async () => {
    apiClient.put.mockRejectedValue(new Error('Voting has closed (Status: 409)'));
    open();
    await userEvent.click((await card('a')).getByRole('button', { name: 'Yes' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That was not saved. Voting has closed');
    await waitFor(async () => expect((await card('a')).getByRole('button', { name: 'Yes' })).toHaveAttribute('aria-pressed', 'false'));
  });

  it('saves a note that was still being typed when the member moves on', async () => {
    open();
    await userEvent.click((await card('a')).getByRole('button', { name: '+ Add a note' }));
    await userEvent.type(screen.getByLabelText('Note about Person a'), 'Kind');
    await userEvent.click(screen.getAllByRole('button', { name: 'Next round' })[0]);
    await waitFor(() => expect(apiClient.put).toHaveBeenCalledWith('/coffee-votes/votes/a', { note: 'Kind' }));
  });

  it('lets a member vote on a different pair than the one due', async () => {
    open();
    await card('a');
    await userEvent.selectOptions(screen.getAllByLabelText('Different pair here?')[0], '2A');
    await card('e');
    expect(screen.queryByRole('region', { name: 'Person a' })).toBeNull();
  });

  it('lists who is missing a vote on review, and is read-only once closed', async () => {
    mine.votes = { a: { vote: 'YES', note: '', tags: [], starred: false, rubric: {} } };
    const view = open('/coffee-chat-voting?view=review');
    await userEvent.click(await screen.findByRole('button', { name: 'Missing a vote (6)' }));
    expect(screen.queryByText('Person a')).toBeNull();
    view.unmount();
    mine.settings.state = 'CLOSED';
    open('/coffee-chat-voting?view=review');
    expect(await screen.findByLabelText('Your vote for Person a')).toBeDisabled();
    expect(screen.getByRole('link', { name: 'Person a' })).toHaveAttribute('href', '/coffee-chat-voting/candidate/a');
    expect(screen.queryByRole('link', { name: 'Person b' })).toBeNull();
  });
});

it('opens on the session running now, then the next one, then the last', () => {
  const sessions = [{ slotId: 1, endTime: '2027-01-15T19:00:00Z' }, { slotId: 2, endTime: '2027-01-15T23:00:00Z' }];
  const at = (time) => currentSession(sessions, Date.parse(time)).slotId;
  expect([at('2027-01-15T18:00:00Z'), at('2027-01-15T20:00:00Z'), at('2027-01-16T20:00:00Z')]).toEqual([1, 2, 2]);
});
