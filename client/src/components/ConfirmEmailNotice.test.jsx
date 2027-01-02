import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import ConfirmEmailNotice from './ConfirmEmailNotice';
import apiClient from '../utils/api';

const auth = { user: null, refreshUser: vi.fn() };
vi.mock('../context/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('../utils/api', () => ({ default: { post: vi.fn() } }));

const applicant = { role: 'USER', email: 'bruin@ucla.edu', emailVerifiedAt: null };

describe('ConfirmEmailNotice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    auth.user = applicant;
  });

  it('shows nothing once the email is confirmed, or for staff', () => {
    auth.user = { ...applicant, emailVerifiedAt: '2026-10-01' };
    const { container, rerender } = render(<ConfirmEmailNotice />);
    expect(container).toBeEmptyDOMElement();
    auth.user = { role: 'MEMBER', email: 'm@ucla.edu' };
    rerender(<ConfirmEmailNotice />);
    expect(container).toBeEmptyDOMElement();
  });

  it('sends a new link to the account address', async () => {
    apiClient.post.mockResolvedValue({});
    render(<ConfirmEmailNotice />);
    await userEvent.click(screen.getByRole('button', { name: /send a new link/i }));
    expect(apiClient.post).toHaveBeenCalledWith('/auth/resend-verification', { email: 'bruin@ucla.edu' });
    expect(await screen.findByText(/we sent a new link to bruin@ucla.edu/i)).toBeInTheDocument();
  });

  it('says so when the link could not be sent', async () => {
    apiClient.post.mockRejectedValue(new Error('x'));
    render(<ConfirmEmailNotice />);
    await userEvent.click(screen.getByRole('button', { name: /send a new link/i }));
    expect(await screen.findByText(/could not send the link/i)).toBeInTheDocument();
  });
});
