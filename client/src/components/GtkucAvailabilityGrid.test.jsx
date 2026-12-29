import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import GtkucAvailabilityGrid from './GtkucAvailabilityGrid';

const range = { firstDay: '2027-01-04', lastDay: '2027-01-05', dayStart: '09:00', dayEnd: '11:00', slotMinutes: 30 };
// jsdom has no PointerEvent, so the pointer type is added to a mouse event.
const press = (element) => {
  const event = new MouseEvent('pointerdown', { bubbles: true, button: 0 });
  Object.defineProperty(event, 'pointerType', { value: 'mouse' });
  fireEvent(element, event);
};
const cell = (name) => screen.getByRole('button', { name: new RegExp(name) });

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-04T17:45:00Z') })); // 9:45 AM in LA
afterEach(() => vi.useRealTimers());

describe('GtkucAvailabilityGrid', () => {
  it('sends the picked times and clears once they are open', async () => {
    const onOpen = vi.fn().mockResolvedValue(true);
    render(<GtkucAvailabilityGrid window={range} onOpen={onOpen} />);
    fireEvent.click(cell('Jan 5, 9:30 AM'));
    fireEvent.click(cell('Jan 4, 10:00 AM'));
    fireEvent.change(screen.getByLabelText(/Location/), { target: { value: 'Kerckhoff' } });
    fireEvent.click(cell('Open 2 times'));
    expect(onOpen).toHaveBeenCalledWith({ location: 'Kerckhoff', capacity: 2, startTimes: ['2027-01-04T10:00', '2027-01-05T09:30'] });
    await waitFor(() => expect(cell('Open times')).toBeDisabled());
  });

  it('keeps the selection when saving fails', async () => {
    const onOpen = vi.fn().mockResolvedValue(false);
    render(<GtkucAvailabilityGrid window={range} onOpen={onOpen} />);
    fireEvent.click(cell('Jan 5, 9:30 AM'));
    fireEvent.change(screen.getByLabelText(/Location/), { target: { value: 'Kerckhoff' } });
    fireEvent.click(cell('Open 1 time'));
    await waitFor(() => expect(onOpen).toHaveBeenCalled());
    expect(cell('Open 1 time')).toBeEnabled();
  });

  it('paints down a day with the mouse, once per cell', () => {
    render(<GtkucAvailabilityGrid window={range} onOpen={vi.fn()} />);
    press(cell('Jan 5, 9:00 AM'));
    fireEvent.pointerEnter(cell('Jan 5, 9:30 AM'));
    fireEvent.pointerUp(window);
    fireEvent.pointerEnter(cell('Jan 5, 10:00 AM'));
    expect(cell('Open 2 times')).toBeInTheDocument();
  });

  it('selects once on a mouse click, whose press already selected it', () => {
    render(<GtkucAvailabilityGrid window={range} onOpen={vi.fn()} />);
    press(cell('Jan 5, 9:00 AM'));
    fireEvent.click(cell('Jan 5, 9:00 AM'), { detail: 1 });
    expect(cell('Open 1 time')).toBeInTheDocument();
  });

  it('blocks times that passed and times already open', () => {
    const slots = [{ id: 's1', startTime: '2027-01-05T18:00:00Z', endTime: '2027-01-05T18:30:00Z', capacity: 2, signups: [{ id: 'a' }] }];
    render(<GtkucAvailabilityGrid window={range} slots={slots} onOpen={vi.fn()} />);
    expect(cell('Jan 4, 9:30 AM, past')).toBeDisabled();
    expect(cell('Jan 5, 10:00 AM, already open, 1 of 2 booked')).toBeDisabled();
    expect(cell('Jan 5, 10:30 AM, free')).toBeEnabled();
  });
});
