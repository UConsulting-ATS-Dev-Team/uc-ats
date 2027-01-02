import React, { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import api from '../utils/api';
import { fetchActiveCycle, slotsCreatedForCycle } from '../utils/activeCycle';
import { canFinishAttendance, isOutstanding } from '../utils/gtkucAttendance';
import AccessControl from '../components/AccessControl';
import GtkucProfileModal from '../components/GtkucProfileModal';
import GtkucAvailabilityGrid from '../components/GtkucAvailabilityGrid';
import SlotContactDialog from '../components/meetings/SlotContactDialog';
import {
  Box,
  Typography,
  Paper,
  TextField,
  Button,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Checkbox,
  Chip,
  Stack,
  Alert,
  CircularProgress,
  Grid,
  Card,
  CardContent,
  Divider,
  IconButton,
  Tooltip
} from '@mui/material';
import {
  Add as AddIcon,
  Schedule as ScheduleIcon,
  LocationOn as LocationIcon,
  People as PeopleIcon,
  CheckCircle as CheckCircleIcon,
  Cancel as CancelIcon,
  Edit as EditIcon,
  OpenInNew as OpenInNewIcon,
  Visibility as VisibilityIcon,
  Event as EventIcon,
  Delete as DeleteIcon,
  Badge as BadgeIcon,
  Sms as SmsIcon
} from '@mui/icons-material';

export default function MemberMeetingSlots() {
  const { token, user } = useAuth();
  const [slots, setSlots] = useState([]);
  const [allSlots, setAllSlots] = useState([]); // Store all slots for filtering
  const [activeCycle, setActiveCycle] = useState(null);
  const [form, setForm] = useState({ location: '', startTime: '', endTime: '', capacity: 2 });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [dateError, setDateError] = useState('');
  const [editingSlot, setEditingSlot] = useState(null);
  const [editForm, setEditForm] = useState({ location: '', startTime: '', endTime: '', capacity: 2 });
  const [editDateError, setEditDateError] = useState('');
  const [notice, setNotice] = useState('');
  const [contactSlot, setContactSlot] = useState(null);
  const [editInitial, setEditInitial] = useState(null);
  const [profileState, setProfileState] = useState(null);
  const [profileModalOpen, setProfileModalOpen] = useState(false);
  const [availabilityWindow, setAvailabilityWindow] = useState(null);
  // ?slot=<id> comes from the attendance reminder email's button: open the
  // page on that slot, once per link, so the host lands on the boxes to tick.
  const [searchParams] = useSearchParams();
  const focusSlotId = searchParams.get('slot');
  const focusedSlotId = useRef(null);

  useEffect(() => {
    api.setToken(token);
  }, [token]);

  // Without a window (an older server) the page keeps its one-slot form only.
  useEffect(() => {
    api
      .get('/member/gtkuc-availability')
      .then((data) => setAvailabilityWindow(data?.window || null))
      .catch((e) => console.error('Failed to load the availability window:', e));
  }, []);

  // Candidate-facing profile must be confirmed once per cycle before the member
  // can open timeslots, so the gate is checked up front.
  const loadProfileState = async () => {
    try {
      const state = await api.get('/member/gtkuc-profile');
      setProfileState(state);
      return state;
    } catch (e) {
      console.error('Failed to load GTKUC profile state:', e);
      return null;
    }
  };

  const loadActiveCycle = async () => {
    try {
      // Use public endpoint so it works for all users (members and admins)
      const active = await fetchActiveCycle(api);
      setActiveCycle(active);
      return active;
    } catch (e) {
      console.error('Failed to load active cycle:', e);
      return null;
    }
  };

  // No active cycle shows nothing, so a member never edits last cycle's slots.
  const filterSlotsByCycle = (slotsToFilter, cycle) =>
    cycle ? slotsCreatedForCycle(slotsToFilter, cycle) : [];

  const load = async () => {
    try {
      setLoading(true);
      setError('');
      const data = await api.get('/member/meeting-slots');
      setAllSlots(data);
      await loadProfileState();
      
      // Load active cycle and filter slots
      const cycle = await loadActiveCycle();
      const filtered = filterSlotsByCycle(data, cycle);
      // A linked slot stays visible even when the cycle filter would hide it
      // (it ended just before a new cycle started, or none is active), or the
      // email's button would open a page without the slot it asks about.
      const linked = focusSlotId && !filtered.some((s) => s.id === focusSlotId)
        ? data.find((s) => s.id === focusSlotId)
        : null;
      setSlots(linked ? [linked, ...filtered] : filtered);
    } catch (e) {
      setError(e.message || 'Failed to load meeting slots');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!focusSlotId || focusedSlotId.current === focusSlotId || loading) return;
    if (!slots.some((s) => s.id === focusSlotId)) return;
    focusedSlotId.current = focusSlotId;
    document.getElementById(`slot-${focusSlotId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [focusSlotId, loading, slots]);

  useEffect(() => {
    load();
    
    // Listen for cycle activation events and reset when a new cycle is activated
    const handleCycleActivated = async () => {
      // Clear slots since they're tied to the previous cycle
      setSlots([]);
      setForm({ location: '', startTime: '', endTime: '', capacity: 2 });
      setEditingSlot(null);
      setEditForm({ location: '', startTime: '', endTime: '', capacity: 2 });
      setError('');
      setDateError('');
      setEditDateError('');
      
      // Reload active cycle and filter existing slots
      const cycle = await loadActiveCycle();
      const filtered = filterSlotsByCycle(allSlots, cycle);
      setSlots(filtered);
      
      // Also reload from server to get any new slots
      await load();
    };
    
    window.addEventListener('cycleActivated', handleCycleActivated);
    
    return () => {
      window.removeEventListener('cycleActivated', handleCycleActivated);
    };
  }, []);

  const validateDate = (dateString) => {
    if (!dateString) return null;
    
    const date = new Date(dateString);
    const year = date.getFullYear();
    
    // Check if year is within reasonable bounds (1900-2100)
    if (year < 1900 || year > 2100) {
      return 'Year must be between 1900 and 2100';
    }
    
    // Check if the date is valid
    if (isNaN(date.getTime())) {
      return 'Invalid date format';
    }
    
    // Check if date is not too far in the past
    const now = new Date();
    const oneYearAgo = new Date(now.getFullYear() - 1, now.getMonth(), now.getDate());
    if (date < oneYearAgo) {
      return 'Date cannot be more than 1 year in the past';
    }
    
    return null;
  };

  const handleDateChange = (field, value) => {
    const error = validateDate(value);
    setDateError(error || '');
    
    if (field === 'startTime' && value) {
      // When start time changes, automatically set end time to 30 minutes later
      const startDate = new Date(value);
      const endDate = new Date(startDate.getTime() + 30 * 60 * 1000); // Add 30 minutes
      
      // Format the end date for datetime-local input
      const formatForInput = (date) => {
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        const hours = String(date.getHours()).padStart(2, '0');
        const minutes = String(date.getMinutes()).padStart(2, '0');
        return `${year}-${month}-${day}T${hours}:${minutes}`;
      };
      
      const endTimeFormatted = formatForInput(endDate);
      setForm({ ...form, [field]: value, endTime: endTimeFormatted });
    } else {
      setForm({ ...form, [field]: value });
    }
  };

  const onCreate = async (e) => {
    e.preventDefault();
    
    // Validate dates before submitting
    const startTimeError = validateDate(form.startTime);
    const endTimeError = validateDate(form.endTime);
    
    if (startTimeError || endTimeError) {
      setDateError(startTimeError || endTimeError);
      return;
    }
    
    // Check if end time is after start time
    if (form.endTime && form.startTime && new Date(form.endTime) <= new Date(form.startTime)) {
      setDateError('End time must be after start time');
      return;
    }
    
    // First slot of the cycle: confirm the candidate-facing profile first.
    const currentProfileState = profileState || (await loadProfileState());
    if (currentProfileState?.confirmationRequired) {
      setProfileModalOpen(true);
      return;
    }

    try {
      setSubmitting(true);
      setError('');
      setDateError('');
      
      
      const response = await api.post('/member/meeting-slots', form);
      
      setForm({ location: '', startTime: '', endTime: '', capacity: 2 });
      await load();
    } catch (e) {
      setError(e.message || 'Failed to create meeting slot');
    } finally {
      setSubmitting(false);
    }
  };

  // Resolves true once the times are open, so the grid knows to clear.
  const openAvailability = async (selection) => {
    const currentProfileState = profileState || (await loadProfileState());
    if (currentProfileState?.confirmationRequired) {
      setProfileModalOpen(true);
      return false;
    }
    try {
      setSubmitting(true);
      setError('');
      setNotice('');
      const { created, skipped } = await api.post('/member/gtkuc-availability', selection);
      const opened = `${created} ${created === 1 ? 'time is' : 'times are'} now open for applicants to book.`;
      setNotice(skipped ? `${opened} ${skipped} overlapped a slot you already have and ${skipped === 1 ? 'was' : 'were'} skipped.` : opened);
      await load();
      return true;
    } catch (e) {
      setError(e.serverMessage || e.message || 'Failed to open your times');
      return false;
    } finally {
      setSubmitting(false);
    }
  };

  const setAttendance = async (signupId, attended) => {
    try {
      await api.patch(`/member/meeting-signups/${signupId}/attendance`, { attended });
      await load();
    } catch (e) {
      setError(e.message || 'Failed to update attendance');
    }
  };

  // Unchecked signups become no-shows, and the attendance reminders stop.
  const setAttendanceDone = async (slot, complete) => {
    try {
      await api.put(`/member/meeting-slots/${slot.id}/attendance-complete`, { complete });
      await load();
    } catch (e) {
      setError(e.message || 'Failed to update attendance');
    }
  };

  const deleteSignup = async (signupId, candidateName) => {
    if (!window.confirm(`Are you sure you want to remove ${candidateName} from this timeslot? This will send them a cancellation email.`)) {
      return;
    }

    try {
      setSubmitting(true);
      setError('');
      await api.delete(`/member/meeting-signups/${signupId}`);
      await load();
    } catch (e) {
      setError(e.message || 'Failed to remove candidate from timeslot');
    } finally {
      setSubmitting(false);
    }
  };

  const startEdit = (slot) => {
    setEditingSlot(slot);
    // Convert UTC time back to datetime-local format for editing
    const startDate = new Date(slot.startTime);
    const endDate = slot.endTime ? new Date(slot.endTime) : null;
    
    
    // Format for datetime-local input - convert from UTC to LA time
    const formatForInput = (date) => {
      // Convert UTC to LA time string, then parse components
      const laTimeStr = date.toLocaleString('en-US', {
        timeZone: 'America/Los_Angeles',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      });

      // Parse the formatted string: "MM/DD/YYYY, HH:MM"
      const [datePart, timePart] = laTimeStr.split(', ');
      const [month, day, year] = datePart.split('/');
      const [hours, minutes] = timePart.split(':');

      const formatted = `${year}-${month}-${day}T${hours}:${minutes}`;
      return formatted;
    };
    
    const startTimeFormatted = formatForInput(startDate);
    const endTimeFormatted = endDate ? formatForInput(endDate) : '';
    
    const initial = {
      location: slot.location,
      startTime: startTimeFormatted,
      endTime: endTimeFormatted,
      capacity: slot.capacity
    };

    setEditForm(initial);
    // Kept so submit can tell a reschedule (which emails everyone who booked)
    // from a capacity tweak (which does not). Comparing the form against the
    // slot's UTC timestamps would mean redoing this conversion to compare.
    setEditInitial(initial);
    setEditDateError('');
  };

  const cancelEdit = () => {
    setEditingSlot(null);
    setEditForm({ location: '', startTime: '', endTime: '', capacity: 2 });
    setEditInitial(null);
    setEditDateError('');
  };

  const onUpdate = async (e) => {
    e.preventDefault();
    
    // Validate dates before submitting
    const startTimeError = validateDate(editForm.startTime);
    const endTimeError = validateDate(editForm.endTime);
    
    if (startTimeError || endTimeError) {
      setEditDateError(startTimeError || endTimeError);
      return;
    }
    
    // Check if end time is after start time
    if (editForm.endTime && editForm.startTime && new Date(editForm.endTime) <= new Date(editForm.startTime)) {
      setEditDateError('End time must be after start time');
      return;
    }
    
    // A time or location change is the one edit that invalidates what signed-up
    // candidates already have in their calendars, so it is the one worth a
    // confirmation. Changing capacity alone emails nobody.
    const signupCount = editingSlot.signups?.length || 0;
    const moved = editInitial && (
      editForm.startTime !== editInitial.startTime ||
      editForm.endTime !== editInitial.endTime ||
      editForm.location !== editInitial.location
    );

    if (moved && signupCount > 0) {
      const confirmed = window.confirm(
        `This will email ${signupCount} signed-up candidate(s) the new time and location. Continue?`
      );
      if (!confirmed) return;
    }

    try {
      setSubmitting(true);
      setError('');
      setNotice('');
      setEditDateError('');

      const response = await api.put(`/member/meeting-slots/${editingSlot.id}`, editForm);
      setEditingSlot(null);
      setEditForm({ location: '', startTime: '', endTime: '', capacity: 2 });
      setEditInitial(null);

      // The server reports deliveries alongside what it expected to send.
      // Anyone it could not reach is still holding the old time and needs
      // telling by hand, so a shortfall is a warning rather than a success.
      const n = response?.notified || {};
      const expected = n.candidatesExpected || 0;
      const emailed = n.candidates || 0;

      if (expected > emailed) {
        setError(
          `Slot moved, but ${expected - emailed} of ${expected} candidate(s) could not be emailed. ` +
          'Contact them directly.'
        );
      } else {
        setNotice(
          emailed > 0
            ? `Meeting slot updated. ${emailed} signed-up candidate(s) emailed the new details.`
            : 'Meeting slot updated.'
        );
      }

      await load();
    } catch (e) {
      setError(e.message || 'Failed to update meeting slot');
    } finally {
      setSubmitting(false);
    }
  };

  const onDelete = async (slotId) => {
    // Find the slot to check if it has signups
    const slot = slots.find(s => s.id === slotId);
    const hasSignups = slot && slot.signups.length > 0;
    
    const confirmMessage = hasSignups 
      ? `Are you sure you want to delete this meeting slot? This will cancel the meeting for ${slot.signups.length} signup(s) and send them cancellation emails. This action cannot be undone.`
      : 'Are you sure you want to delete this meeting slot? This action cannot be undone.';
    
    if (!window.confirm(confirmMessage)) {
      return;
    }
    
    try {
      setSubmitting(true);
      setError('');
      await api.delete(`/member/meeting-slots/${slotId}`);
      await load();
    } catch (e) {
      setError(e.message || 'Failed to delete meeting slot');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddToCalendar = (slot) => {
    try {
      // Use stored UTC timestamps directly and let Google Calendar handle conversion
      const utcStartDate = new Date(slot.startTime);
      const utcEndDate = slot.endTime ? new Date(slot.endTime) : new Date(utcStartDate.getTime() + 30 * 60 * 1000);

      // Format for Google Calendar (UTC, no manual offsets)
      const formatDateForGoogle = (date) => date.toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';

      const startTime = formatDateForGoogle(utcStartDate);
      const endTime = formatDateForGoogle(utcEndDate);

      const eventTitle = 'Get to Know UC - Meeting Slot';

      // For human-readable text, format in Los Angeles tz (handles PST/PDT automatically)
      const timeString = utcStartDate.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZone: 'America/Los_Angeles'
      });
      const dateString = utcStartDate.toLocaleDateString('en-US', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric',
        timeZone: 'America/Los_Angeles'
      });

      const eventDescription = `Get to Know UC Meeting Slot\n\nMeeting Details:\nDate: ${dateString}\nTime: ${timeString} PT\nLocation: ${slot.location}\n\nThis is your scheduled meeting slot for "Get to Know UC" where you'll meet with potential candidates.`;
      const eventLocation = slot.location;

      const googleCalendarUrl = new URL('https://calendar.google.com/calendar/render');
      googleCalendarUrl.searchParams.set('action', 'TEMPLATE');
      googleCalendarUrl.searchParams.set('text', eventTitle);
      googleCalendarUrl.searchParams.set('dates', `${startTime}/${endTime}`);
      googleCalendarUrl.searchParams.set('details', eventDescription);
      googleCalendarUrl.searchParams.set('location', eventLocation);
      googleCalendarUrl.searchParams.set('sf', 'true');
      googleCalendarUrl.searchParams.set('output', 'xml');
      // Ensure Calendar UI opens with the intended timezone
      googleCalendarUrl.searchParams.set('ctz', 'America/Los_Angeles');

      window.open(googleCalendarUrl.toString(), '_blank');
    } catch (error) {
      console.error('Error adding to calendar:', error);
      alert('Failed to open calendar. Please try again.');
    }
  };

  const formatDateTime = (dateTime) => {
    const date = new Date(dateTime);
    return date.toLocaleString('en-US', {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
      timeZone: 'America/Los_Angeles'
    });
  };

  const getSlotStatus = (slot) => {
    const now = new Date();
    // Compare times in UTC (no conversion needed)
    const startTime = new Date(slot.startTime);
    const endTime = slot.endTime ? new Date(slot.endTime) : new Date(startTime.getTime() + 60 * 60 * 1000); // Default 1 hour

    if (now < startTime) return 'upcoming';
    if (now >= startTime && now <= endTime) return 'active';
    return 'completed';
  };

  const getStatusColor = (status) => {
    switch (status) {
      case 'upcoming': return 'primary';
      case 'active': return 'success';
      case 'completed': return 'default';
      default: return 'default';
    }
  };


  return (
    <AccessControl allowedRoles={['ADMIN', 'MEMBER']}>
      <Box sx={{ maxWidth: 1200, mx: 'auto', p: 0 }}>
      {/* Header */}
      <Box sx={{ mb: 4 }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 2 }}>
          <Box>
            <Typography variant="h3" component="h1" sx={{ fontWeight: 700, color: 'text.primary' }}>
              Get to Know UC
            </Typography>
            <Typography variant="body1" color="text.secondary" sx={{ mt: 1 }}>
              Manage your meeting slots and track attendance for 1:2 meetings with potential candidates.
            </Typography>
          </Box>
          <Stack direction="row" spacing={1}>
          <Button
            variant="outlined"
            startIcon={<BadgeIcon />}
            onClick={() => setProfileModalOpen(true)}
            sx={{ minWidth: 180 }}
          >
            My Candidate Profile
          </Button>
          <Button
            variant="outlined"
            startIcon={<VisibilityIcon />}
            endIcon={<OpenInNewIcon />}
            onClick={() => window.open('/meet', '_blank')}
            sx={{ 
              minWidth: 200,
              borderColor: 'primary.main',
              color: 'primary.main',
              '&:hover': {
                borderColor: 'primary.dark',
                backgroundColor: 'primary.50'
              }
            }}
          >
            View Public Page
          </Button>
          </Stack>
        </Box>
      </Box>

      {profileState?.confirmationRequired && (
        <Alert
          severity="warning"
          sx={{ mb: 3 }}
          action={
            <Button color="inherit" size="small" onClick={() => setProfileModalOpen(true)}>
              Confirm profile
            </Button>
          }
        >
          {profileState.missingFields?.length > 0
            ? `Candidates see your profile when they pick a timeslot. Add your ${profileState.missingFields.join(', ')} before opening timeslots.`
            : `Confirm your Get to Know UC profile for ${
                profileState.activeCycle?.name || 'this cycle'
              } before opening timeslots.`}
        </Alert>
      )}

      {error && (
        <Alert severity="error" sx={{ mb: 3 }} onClose={() => setError('')}>
          {error}
        </Alert>
      )}

      {notice && (
        <Alert severity="success" sx={{ mb: 3 }} onClose={() => setNotice('')}>
          {notice}
        </Alert>
      )}

      <GtkucProfileModal
        open={profileModalOpen}
        state={profileState}
        required={Boolean(profileState?.confirmationRequired)}
        onClose={() => setProfileModalOpen(false)}
        onSaved={(updated) => {
          setProfileState(updated);
          setProfileModalOpen(false);
        }}
      />

      {availabilityWindow && (
        <GtkucAvailabilityGrid window={availabilityWindow} slots={allSlots} onOpen={openAvailability} busy={submitting} />
      )}

      {/* Create New Slot Form */}
      <Paper sx={{ p: 3, mb: 4 }}>
        <Typography variant="h5" component="h2" sx={{ fontWeight: 600, mb: 3, color: 'text.primary' }}>
          Create One Meeting Slot
        </Typography>
        
        <Box component="form" onSubmit={onCreate}>
          <Grid container spacing={3}>
            <Grid item xs={12} md={3}>
              <TextField
                fullWidth
                label="Location"
                placeholder="e.g., Kerckhoff 152"
                value={form.location}
                onChange={(e) => setForm({ ...form, location: e.target.value })}
                required
                InputProps={{
                  startAdornment: <LocationIcon sx={{ color: 'text.secondary', mr: 1 }} />
                }}
              />
            </Grid>
            <Grid item xs={12} md={3}>
              <TextField
                fullWidth
                label="Start Time"
                type="datetime-local"
                value={form.startTime}
                onChange={(e) => handleDateChange('startTime', e.target.value)}
                required
                error={!!dateError}
                helperText={dateError}
                inputProps={{
                  min: new Date().toISOString().slice(0, 16), // Prevent past dates
                  max: new Date(new Date().getFullYear() + 1, 11, 31).toISOString().slice(0, 16) // Max 1 year in future
                }}
                InputProps={{
                  startAdornment: <ScheduleIcon sx={{ color: 'text.secondary', mr: 1 }} />
                }}
                InputLabelProps={{ shrink: true }}
              />
            </Grid>
            <Grid item xs={12} md={3}>
              <TextField
                fullWidth
                label="End Time (Optional)"
                type="datetime-local"
                value={form.endTime}
                onChange={(e) => handleDateChange('endTime', e.target.value)}
                inputProps={{
                  min: form.startTime || new Date().toISOString().slice(0, 16),
                  max: new Date(new Date().getFullYear() + 1, 11, 31).toISOString().slice(0, 16)
                }}
                InputProps={{
                  startAdornment: <ScheduleIcon sx={{ color: 'text.secondary', mr: 1 }} />
                }}
                InputLabelProps={{ shrink: true }}
              />
            </Grid>
            <Grid item xs={12} md={2}>
              <TextField
                fullWidth
                label="Capacity"
                type="number"
                min={1}
                max={10}
                value={form.capacity}
                onChange={(e) => {
                  const value = e.target.value;
                  // Allow empty string during editing, but default to 2 when form is reset
                  if (value === '') {
                    setForm({ ...form, capacity: '' });
                  } else {
                    const numValue = parseInt(value, 10);
                    if (!isNaN(numValue) && numValue >= 1 && numValue <= 10) {
                      setForm({ ...form, capacity: numValue });
                    }
                  }
                }}
                onBlur={(e) => {
                  // Ensure we have a valid number when field loses focus
                  const value = e.target.value;
                  if (value === '' || isNaN(parseInt(value, 10))) {
                    setForm({ ...form, capacity: 2 });
                  }
                }}
                InputProps={{
                  startAdornment: <PeopleIcon sx={{ color: 'text.secondary', mr: 1 }} />
                }}
              />
            </Grid>
            <Grid item xs={12} md={1}>
              <Button
                type="submit"
                variant="contained"
                fullWidth
                disabled={submitting || !!dateError || !form.location || !form.startTime || !form.capacity || form.capacity < 1 || form.capacity > 10}
                startIcon={<AddIcon />}
                sx={{ height: '56px' }}
              >
                {submitting ? 'Creating...' : 'Create'}
              </Button>
            </Grid>
          </Grid>
        </Box>
      </Paper>

      {/* Edit Meeting Slot Form */}
      {editingSlot && (
        <Paper sx={{ p: 3, mb: 4, border: '2px solid', borderColor: 'primary.main' }}>
          <Typography variant="h5" component="h2" sx={{ fontWeight: 600, mb: 3, color: 'text.primary' }}>
            Edit Meeting Slot
          </Typography>

          {editingSlot.signups?.length > 0 && (
            <Alert severity="info" sx={{ mb: 3 }}>
              {editingSlot.signups.length} candidate(s) have signed up for this slot. You can still
              reschedule it. They keep their spot, and we email them the new time and location.
            </Alert>
          )}

          <Box component="form" onSubmit={onUpdate}>
            <Grid container spacing={3}>
              <Grid item xs={12} md={3}>
                <TextField
                  fullWidth
                  label="Location"
                  placeholder="e.g., Kerckhoff 152"
                  value={editForm.location}
                  onChange={(e) => setEditForm({ ...editForm, location: e.target.value })}
                  required
                  InputProps={{
                    startAdornment: <LocationIcon sx={{ color: 'text.secondary', mr: 1 }} />
                  }}
                />
              </Grid>
              <Grid item xs={12} md={3}>
                <TextField
                  fullWidth
                  label="Start Time"
                  type="datetime-local"
                  value={editForm.startTime}
                  onChange={(e) => {
                    const error = validateDate(e.target.value);
                    setEditDateError(error || '');
                    
                    if (e.target.value) {
                      // When start time changes, automatically set end time to 30 minutes later
                      const startDate = new Date(e.target.value);
                      const endDate = new Date(startDate.getTime() + 30 * 60 * 1000); // Add 30 minutes
                      
                      // Format the end date for datetime-local input
                      const formatForInput = (date) => {
                        const year = date.getFullYear();
                        const month = String(date.getMonth() + 1).padStart(2, '0');
                        const day = String(date.getDate()).padStart(2, '0');
                        const hours = String(date.getHours()).padStart(2, '0');
                        const minutes = String(date.getMinutes()).padStart(2, '0');
                        return `${year}-${month}-${day}T${hours}:${minutes}`;
                      };
                      
                      const endTimeFormatted = formatForInput(endDate);
                      setEditForm({ ...editForm, startTime: e.target.value, endTime: endTimeFormatted });
                    } else {
                      setEditForm({ ...editForm, startTime: e.target.value });
                    }
                  }}
                  required
                  error={!!editDateError}
                  helperText={editDateError}
                  inputProps={{
                    min: new Date().toISOString().slice(0, 16),
                    max: new Date(new Date().getFullYear() + 1, 11, 31).toISOString().slice(0, 16)
                  }}
                  InputProps={{
                    startAdornment: <ScheduleIcon sx={{ color: 'text.secondary', mr: 1 }} />
                  }}
                  InputLabelProps={{ shrink: true }}
                />
              </Grid>
              <Grid item xs={12} md={3}>
                <TextField
                  fullWidth
                  label="End Time (Optional)"
                  type="datetime-local"
                  value={editForm.endTime}
                  onChange={(e) => {
                    const error = validateDate(e.target.value);
                    setEditDateError(error || '');
                    setEditForm({ ...editForm, endTime: e.target.value });
                  }}
                  inputProps={{
                    min: editForm.startTime || new Date().toISOString().slice(0, 16),
                    max: new Date(new Date().getFullYear() + 1, 11, 31).toISOString().slice(0, 16)
                  }}
                  InputProps={{
                    startAdornment: <ScheduleIcon sx={{ color: 'text.secondary', mr: 1 }} />
                  }}
                  InputLabelProps={{ shrink: true }}
                />
              </Grid>
              <Grid item xs={12} md={2}>
                <TextField
                  fullWidth
                  label="Capacity"
                  type="number"
                  min={1}
                  max={10}
                  value={editForm.capacity}
                  onChange={(e) => {
                    const value = e.target.value;
                    if (value === '') {
                      setEditForm({ ...editForm, capacity: '' });
                    } else {
                      const numValue = parseInt(value, 10);
                      if (!isNaN(numValue) && numValue >= 1 && numValue <= 10) {
                        setEditForm({ ...editForm, capacity: numValue });
                      }
                    }
                  }}
                  onBlur={(e) => {
                    const value = e.target.value;
                    if (value === '' || isNaN(parseInt(value, 10))) {
                      setEditForm({ ...editForm, capacity: 2 });
                    }
                  }}
                  InputProps={{
                    startAdornment: <PeopleIcon sx={{ color: 'text.secondary', mr: 1 }} />
                  }}
                />
              </Grid>
              <Grid item xs={12} md={1}>
                <Stack spacing={1}>
                  <Button
                    type="submit"
                    variant="contained"
                    fullWidth
                    disabled={submitting || !!editDateError || !editForm.location || !editForm.startTime || !editForm.capacity || editForm.capacity < 1 || editForm.capacity > 10}
                    startIcon={<EditIcon />}
                    sx={{ height: '28px' }}
                  >
                    {submitting ? 'Updating...' : 'Update'}
                  </Button>
                  <Button
                    type="button"
                    variant="outlined"
                    fullWidth
                    onClick={cancelEdit}
                    disabled={submitting}
                    sx={{ height: '28px' }}
                  >
                    Cancel
                  </Button>
                </Stack>
              </Grid>
            </Grid>
          </Box>
        </Paper>
      )}

      {/* Meeting Slots List */}
      <Paper sx={{ p: 3 }}>
        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', mb: 3 }}>
          <Typography variant="h5" component="h2" sx={{ fontWeight: 600, color: 'text.primary' }}>
            Your Meeting Slots
          </Typography>
          <Chip
            label={`${slots.length} Total`}
            color="primary"
            variant="outlined"
          />
        </Box>

        {loading ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', p: 4 }}>
            <CircularProgress />
          </Box>
        ) : slots.length === 0 ? (
          <Box sx={{ textAlign: 'center', p: 4 }}>
            <ScheduleIcon sx={{ fontSize: 60, color: 'text.muted', mb: 2 }} />
            <Typography variant="h6" color="text.secondary" sx={{ mb: 1 }}>
              No Meeting Slots Yet
            </Typography>
            <Typography variant="body2" color="text.secondary">
              Create your first meeting slot to start connecting with potential candidates.
            </Typography>
          </Box>
        ) : (
          <Stack spacing={3}>
            {slots.map((slot) => {
              const status = getSlotStatus(slot);
              const attendedCount = slot.signups.filter(s => s.attended).length;
              
              return (
                <Card
                  key={slot.id}
                  id={`slot-${slot.id}`}
                  variant="outlined"
                  sx={slot.id === focusSlotId ? { borderColor: 'primary.main', borderWidth: 2 } : undefined}
                >
                  <CardContent>
                    <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', mb: 2 }}>
                      <Box>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 1 }}>
                          <Typography variant="h6" sx={{ fontWeight: 600 }}>
                            {formatDateTime(slot.startTime)}
                          </Typography>
                          <Chip
                            label={status.charAt(0).toUpperCase() + status.slice(1)}
                            color={getStatusColor(status)}
                            size="small"
                          />
                        </Box>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mb: 1 }}>
                          <LocationIcon sx={{ fontSize: 16, color: 'text.secondary' }} />
                          <Typography variant="body2" color="text.secondary">
                            {slot.location}
                          </Typography>
                        </Box>
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
                          <PeopleIcon sx={{ fontSize: 16, color: 'text.secondary' }} />
                          <Typography variant="body2" color="text.secondary">
                            {slot.signups.length} / {slot.capacity} signed up
                            {attendedCount > 0 && ` • ${attendedCount} attended`}
                          </Typography>
                        </Box>
                      </Box>
                      <Box sx={{ display: 'flex', gap: 1 }}>
                        <Tooltip title="Add to Google Calendar">
                          <IconButton 
                            size="small"
                            onClick={() => handleAddToCalendar(slot)}
                            sx={{ color: 'primary.main' }}
                          >
                            <EventIcon />
                          </IconButton>
                        </Tooltip>
                        <Tooltip title="Edit slot">
                          <IconButton 
                            size="small"
                            onClick={() => startEdit(slot)}
                            disabled={editingSlot !== null}
                          >
                            <EditIcon />
                          </IconButton>
                        </Tooltip>
                        <Tooltip title={slot.signups.length > 0 ? "Delete slot (will send cancellation emails)" : "Delete slot"}>
                          <IconButton 
                            size="small"
                            onClick={() => onDelete(slot.id)}
                            disabled={editingSlot !== null}
                            sx={{ color: 'error.main' }}
                          >
                            <CancelIcon />
                          </IconButton>
                        </Tooltip>
                      </Box>
                    </Box>

                    {slot.signups.length > 0 && (
                      <>
                        <Divider sx={{ my: 2 }} />
                        <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 1, mb: 2 }}>
                          <Typography variant="subtitle2" sx={{ fontWeight: 600 }}>
                            Signups ({slot.signups.length})
                          </Typography>
                          <Button
                            size="small"
                            variant="outlined"
                            startIcon={<SmsIcon />}
                            onClick={() => setContactSlot(slot)}
                          >
                            iMessage / email signups
                          </Button>
                        </Box>
                        <TableContainer className="responsive-table">
                          <Table size="small">
                            <TableHead>
                              <TableRow>
                                <TableCell>Name</TableCell>
                                <TableCell>Email</TableCell>
                                <TableCell>Student ID</TableCell>
                                <TableCell align="center">Attended</TableCell>
                                <TableCell align="center">Actions</TableCell>
                              </TableRow>
                            </TableHead>
                            <TableBody>
                              {slot.signups.map((signup) => (
                                <TableRow key={signup.id}>
                                  <TableCell data-label="Name">
                                    <Typography variant="body2" sx={{ fontWeight: 500 }}>
                                      {signup.fullName}
                                    </Typography>
                                  </TableCell>
                                  <TableCell data-label="Email">
                                    <Typography variant="body2" color="text.secondary">
                                      {signup.email}
                                    </Typography>
                                  </TableCell>
                                  <TableCell data-label="Student ID">
                                    <Typography variant="body2" color="text.secondary">
                                      {signup.studentId || '-'}
                                    </Typography>
                                  </TableCell>
                                  <TableCell data-label="Attended" align="center">
                                    <Checkbox
                                      checked={signup.attended}
                                      onChange={(e) => setAttendance(signup.id, e.target.checked)}
                                      color="success"
                                      inputProps={{ 'aria-label': `${signup.fullName} attended` }}
                                    />
                                  </TableCell>
                                  <TableCell data-label="Actions" align="center">
                                    <Tooltip title="Remove candidate from this timeslot">
                                      <IconButton
                                        size="small"
                                        onClick={() => deleteSignup(signup.id, signup.fullName)}
                                        disabled={submitting}
                                        sx={{ color: 'error.main' }}
                                      >
                                        <DeleteIcon fontSize="small" />
                                      </IconButton>
                                    </Tooltip>
                                  </TableCell>
                                </TableRow>
                              ))}
                            </TableBody>
                          </Table>
                        </TableContainer>
                        {canFinishAttendance(slot) && (
                          <Alert
                            severity={isOutstanding(slot) ? 'warning' : slot.attendanceMarkedAt ? 'success' : 'info'}
                            sx={{ mt: 2 }}
                            action={
                              slot.attendanceMarkedAt ? (
                                <Button color="inherit" size="small" onClick={() => setAttendanceDone(slot, false)}>
                                  Reopen
                                </Button>
                              ) : (
                                <Button color="inherit" size="small" onClick={() => setAttendanceDone(slot, true)}>
                                  Attendance done
                                </Button>
                              )
                            }
                          >
                            {slot.attendanceMarkedAt
                              ? 'Attendance finished. Anyone unchecked counts as a no-show.'
                              : attendedCount === slot.signups.length
                                ? 'Everyone is checked, so attendance is done.'
                                : 'Check everyone who came, then press Attendance done. Until then you will be reminded.'}
                          </Alert>
                        )}
                      </>
                    )}
                  </CardContent>
                </Card>
              );
            })}
          </Stack>
        )}
      </Paper>

      <SlotContactDialog
        open={!!contactSlot}
        onClose={() => setContactSlot(null)}
        slot={contactSlot}
        hostName={user?.fullName}
      />
    </Box>
    </AccessControl>
  );
}


