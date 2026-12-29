import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Box, Button, MenuItem, Paper, Stack, TextField, Typography } from '@mui/material';
import { dayLabel, laLocal, slotAt, timeLabel, windowDays, windowTimes } from '../utils/gtkucWindow';

const CELL = 28;

const Swatch = ({ sx, children }) => (
  <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.75 }}>
    <Box sx={{ width: 16, height: 16, borderRadius: 0.5, border: 1, borderColor: 'divider', ...sx }} />
    <Typography variant="body2" color="text.secondary">{children}</Typography>
  </Box>
);

const CHOSEN = { bgcolor: 'primary.main' };
const OPEN = { bgcolor: 'success.light' };
const PAST = { bgcolor: 'action.disabledBackground' };

/**
 * A week of half-hour cells a member taps, or drags across with a mouse, to say
 * when they are free. `slots` are the slots they already have, shown as taken.
 * `onOpen({ location, capacity, startTimes })` resolves true once they are
 * saved, which clears the selection.
 */
export default function GtkucAvailabilityGrid({ window: range, slots = [], onOpen, busy = false }) {
  const [chosen, setChosen] = useState(() => new Set());
  const [location, setLocation] = useState('');
  const [capacity, setCapacity] = useState(2);
  // While the mouse is down: true paints cells on, false paints them off.
  const painting = useRef(null);
  // Set when a mouse press already changed the cell, so its click does not undo it.
  const pressed = useRef(false);

  const days = useMemo(() => windowDays(range), [range]);
  const times = useMemo(() => windowTimes(range), [range]);
  const now = laLocal(new Date());
  const over = days.every((day) => `${day}T${times[times.length - 1]}` <= now);

  useEffect(() => {
    const stop = () => { painting.current = null; };
    globalThis.addEventListener('pointerup', stop);
    return () => globalThis.removeEventListener('pointerup', stop);
  }, []);

  const set = (cell, on) =>
    setChosen((current) => {
      if (current.has(cell) === on) return current;
      const next = new Set(current);
      if (on) next.add(cell);
      else next.delete(cell);
      return next;
    });

  const submit = async (event) => {
    event.preventDefault();
    const saved = await onOpen({ location: location.trim(), capacity, startTimes: [...chosen].sort() });
    if (saved) setChosen(new Set());
  };

  const span = `${dayLabel(range.firstDay, { month: 'long', day: 'numeric' })} to ${dayLabel(range.lastDay, { month: 'long', day: 'numeric' })}`;

  return (
    <Paper sx={{ p: { xs: 2, md: 3 }, mb: 4 }}>
      <Typography variant="h5" component="h2" sx={{ fontWeight: 600, color: 'text.primary' }}>
        Add Your Availability
      </Typography>
      <Typography variant="body1" color="text.secondary" sx={{ mt: 0.5, mb: 2 }}>
        {span}. Tap each time you are free, or drag down a day. Applicants can book any time you open.
      </Typography>

      {over ? (
        <Alert severity="info">This availability window has ended.</Alert>
      ) : (
        <Box component="form" onSubmit={submit}>
          <Stack direction="row" spacing={2} useFlexGap sx={{ flexWrap: 'wrap', mb: 1.5 }}>
            <Swatch sx={CHOSEN}>Selected</Swatch>
            <Swatch sx={OPEN}>Already open</Swatch>
            <Swatch sx={PAST}>Past</Swatch>
          </Stack>

          <Box sx={{ overflowX: 'auto', border: 1, borderColor: 'divider', borderRadius: 1 }}>
            <Box
              role="group"
              aria-label={`Availability, ${span}`}
              sx={{ display: 'grid', gridTemplateColumns: `76px repeat(${days.length}, minmax(84px, 1fr))`, userSelect: 'none' }}
            >
              <Box sx={{ position: 'sticky', left: 0, zIndex: 1, bgcolor: 'background.paper' }} />
              {days.map((day) => (
                <Typography key={day} variant="body2" sx={{ py: 1, fontWeight: 600, textAlign: 'center' }}>
                  {dayLabel(day)}
                </Typography>
              ))}

              {times.map((time) => (
                <React.Fragment key={time}>
                  <Typography
                    variant="caption"
                    color="text.secondary"
                    sx={{ position: 'sticky', left: 0, zIndex: 1, bgcolor: 'background.paper', height: CELL, pr: 1, lineHeight: `${CELL}px`, textAlign: 'right' }}
                  >
                    {time.endsWith(':00') ? timeLabel(time) : ''}
                  </Typography>
                  {days.map((day) => {
                    const cell = `${day}T${time}`;
                    const mine = slotAt(slots, cell, range.slotMinutes);
                    const past = cell <= now;
                    const on = chosen.has(cell);
                    const booked = mine?.signups?.length || 0;
                    const state = mine ? `already open, ${booked} of ${mine.capacity} booked` : past ? 'past' : on ? 'selected' : 'free';
                    return (
                      <Box
                        key={cell}
                        component="button"
                        type="button"
                        disabled={Boolean(mine) || past || busy}
                        aria-pressed={mine || past ? undefined : on}
                        aria-label={`${dayLabel(day)}, ${timeLabel(time)}, ${state}`}
                        onPointerDown={(e) => {
                          pressed.current = false;
                          if (e.pointerType !== 'mouse' || e.button !== 0) return;
                          painting.current = !on;
                          pressed.current = true;
                          set(cell, !on);
                        }}
                        onPointerEnter={() => painting.current !== null && set(cell, painting.current)}
                        onClick={(e) => {
                          // detail is 0 for the keyboard, which never presses a pointer.
                          if (!pressed.current || e.detail === 0) set(cell, !on);
                          pressed.current = false;
                        }}
                        sx={{
                          height: CELL, p: 0, m: 0, font: 'inherit', fontSize: 12, cursor: 'pointer',
                          border: 0, borderLeft: 1, borderTop: 1, borderColor: 'divider', bgcolor: 'background.paper', color: 'text.primary',
                          '&:hover:enabled': { bgcolor: on ? 'primary.dark' : 'action.hover' },
                          '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: -2 },
                          '&:disabled': { cursor: 'default' },
                          ...(mine ? OPEN : past ? PAST : on ? CHOSEN : {}),
                        }}
                      >
                        {mine && booked > 0 ? `${booked}/${mine.capacity}` : ''}
                      </Box>
                    );
                  })}
                </React.Fragment>
              ))}
            </Box>
          </Box>

          <Stack direction={{ xs: 'column', sm: 'row' }} spacing={2} sx={{ mt: 2, alignItems: { sm: 'center' } }}>
            <TextField
              label="Location"
              placeholder="e.g., Kerckhoff Patio"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              required
              sx={{ flex: 1 }}
            />
            <TextField select label="Spots per time" value={capacity} onChange={(e) => setCapacity(Number(e.target.value))} sx={{ minWidth: 150 }}>
              {[1, 2, 3, 4].map((n) => <MenuItem key={n} value={n}>{n}</MenuItem>)}
            </TextField>
            {chosen.size > 0 && (
              <Button onClick={() => setChosen(new Set())} disabled={busy}>Clear</Button>
            )}
            <Button type="submit" variant="contained" disabled={busy || chosen.size === 0 || !location.trim()} sx={{ minHeight: 56, px: 3 }}>
              {busy ? 'Opening...' : chosen.size === 0 ? 'Open times' : `Open ${chosen.size} ${chosen.size === 1 ? 'time' : 'times'}`}
            </Button>
          </Stack>
        </Box>
      )}
    </Paper>
  );
}
