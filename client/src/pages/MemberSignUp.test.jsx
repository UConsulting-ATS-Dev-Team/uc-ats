import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import MemberSignUp from './MemberSignUp';
import { useAuth } from '../context/AuthContext';

vi.mock('../context/AuthContext', () => ({ useAuth: vi.fn() }));
vi.mock('../components/UConsultingLogo', () => ({ default: () => null }));

const registerMember = vi.fn();

const open = (path) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/member-signup" element={<MemberSignUp />} />
        <Route path="/login" element={<div>Login Page</div>} />
        <Route path="/dashboard" element={<div>Dashboard Page</div>} />
      </Routes>
    </MemoryRouter>
  );

const fillAndSend = async () => {
  const type = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  type(/Full Name/i, 'Pam Beesly');
  type(/Email/i, 'pam@example.com');
  type(/Student ID/i, '987654321');
  type(/Password/i, 'a-long-enough-password');
  fireEvent.mouseDown(screen.getByRole('combobox'));
  fireEvent.click((await screen.findAllByRole('option')).at(-1));
  fireEvent.click(document.querySelector('button[type="submit"]'));
};

describe('MemberSignUp', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuth.mockReturnValue({ registerMember, user: null, loading: false });
  });

  it('sends a visitor with no code to the login page', () => {
    open('/member-signup');
    expect(screen.getByText('Login Page')).toBeInTheDocument();
  });

  it('sends the code from the link to the server, decoded', async () => {
    registerMember.mockResolvedValue({ success: true });
    open(`/member-signup?token=${encodeURIComponent('fake+code/1=')}`);
    await fillAndSend();
    expect(await screen.findByText('Dashboard Page')).toBeInTheDocument();
    expect(registerMember).toHaveBeenCalledWith(expect.objectContaining({ accessToken: 'fake+code/1=' }));
  });

  it('shows the reason when the server refuses the code', async () => {
    registerMember.mockResolvedValue({ success: false, error: 'This sign-up link is not valid.' });
    open('/member-signup?token=wrong');
    await fillAndSend();
    expect(await screen.findByText('This sign-up link is not valid.')).toBeInTheDocument();
  });
});
