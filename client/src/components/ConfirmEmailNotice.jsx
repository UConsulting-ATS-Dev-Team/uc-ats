import React, { useState } from 'react';
import { Alert, Button, Stack } from '@mui/material';
import { useAuth } from '../context/AuthContext';
import apiClient from '../utils/api';

// Shown on every applicant page until the account's email is confirmed. The
// server does not open an application for an unconfirmed address, so without
// this the pages would only say no.
const ConfirmEmailNotice = () => {
  const { user, refreshUser } = useAuth();
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');

  if (user?.role !== 'USER' || user.emailVerifiedAt) return null;

  const resend = async () => {
    setError('');
    try {
      await apiClient.post('/auth/resend-verification', { email: user.email });
      setSent(true);
    } catch (e) {
      setError(e.serverMessage || 'We could not send the link. Try again in a minute.');
    }
  };

  return (
    <Alert severity={error ? 'error' : 'warning'} sx={{ mb: 3 }}>
      <strong>Confirm your email to see your application and book interviews.</strong>{' '}
      {error ||
        (sent
          ? `We sent a new link to ${user.email}. Check your spam folder too.`
          : `Open the link we sent to ${user.email}.`)}
      <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
        <Button size="small" variant="outlined" color="inherit" onClick={resend} disabled={sent}>
          {sent ? 'Link sent' : 'Send a new link'}
        </Button>
        <Button size="small" color="inherit" onClick={refreshUser}>
          I&apos;ve confirmed it
        </Button>
      </Stack>
    </Alert>
  );
};

export default ConfirmEmailNotice;
