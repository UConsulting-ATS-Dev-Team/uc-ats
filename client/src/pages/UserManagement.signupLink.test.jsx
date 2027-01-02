import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import UserManagement from './UserManagement';
import apiClient from '../utils/api';

vi.mock('../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'admin-1', role: 'ADMIN' }, updateUser: vi.fn() }),
}));
vi.mock('../components/AccessControl', () => ({ default: ({ children }) => children }));
vi.mock('../components/MemberAvatar', () => ({ default: () => null }));

const LINK = `${window.location.origin}/member-signup?token=fake%2Bcode%2F1%3D`;
let codeReply;

const clickCopy = async () => {
  render(<MemoryRouter><UserManagement /></MemoryRouter>);
  fireEvent.click(await screen.findByRole('button', { name: /copy member signup link/i }));
};

describe('UserManagement member sign-up link', () => {
  beforeEach(() => {
    codeReply = () => Promise.resolve({ code: 'fake+code/1=' });
    vi.spyOn(apiClient, 'get').mockImplementation((url) => {
      if (url === '/admin/member-signup-code') return codeReply();
      if (url.startsWith('/admin/users/classes')) {
        return Promise.resolve({ total: 0, classes: [], unknown: { value: 'x', label: 'Unknown', count: 0 } });
      }
      return Promise.resolve([]);
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('copies a link built from the code the server returns', async () => {
    const writeText = vi.fn().mockResolvedValue();
    vi.stubGlobal('ClipboardItem', undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await clickCopy();
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(LINK));
    expect(await screen.findByText(/link copied/i)).toBeInTheDocument();
  });

  it('starts the copy inside the click where the browser supports it', async () => {
    let copied;
    const write = vi.fn(async ([item]) => { copied = await new Promise(async (done) => {
        const reader = new FileReader();
        reader.onload = () => done(reader.result);
        reader.readAsText(await item.data['text/plain']);
      }); });
    vi.stubGlobal('ClipboardItem', class { constructor(data) { this.data = data; } });
    vi.stubGlobal('navigator', { clipboard: { write } });
    await clickCopy();
    expect(write).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(copied).toBe(LINK));
  });

  it('says so when the server does not return the code', async () => {
    codeReply = () => Promise.reject(new Error('down'));
    const writeText = vi.fn();
    vi.stubGlobal('ClipboardItem', undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    await clickCopy();
    expect(await screen.findByText(/failed to copy link/i)).toBeInTheDocument();
    expect(writeText).not.toHaveBeenCalled();
  });
});
