import express from 'express';
import { requireAuth, requireAdmin, requireAdminOrMember } from '../middleware/auth.js';
import {
  chooseTable, closeVoting, getCandidateVotes, getMine, getResults, getSetup, getStatus,
  reopenVoting, saveSettings, saveVote, setDiscussion, setTable,
} from '../services/coffeeVotes/voting.js';

// Coffee chat voting. The rules live in services/coffeeVotes/; this file only
// maps HTTP onto them. Setting up, closing and the results are admin-only.

const router = express.Router();

router.use(requireAuth, requireAdminOrMember);

const handle = (label, handler) => async (req, res) => {
  try {
    res.json(await handler(req));
  } catch (error) {
    if (error.status) return res.status(error.status).json({ error: error.message, code: error.code });
    console.error(`[${label}]`, error);
    res.status(500).json({ error: 'Coffee chat voting request failed' });
  }
};

router.get('/status', handle('GET /api/coffee-votes/status', (req) => getStatus({ user: req.user })));
router.get('/mine', handle('GET /api/coffee-votes/mine', (req) => getMine({ user: req.user })));
router.put('/sessions/:slotId/table', handle('PUT /api/coffee-votes/sessions/:slotId/table',
  (req) => chooseTable({ user: req.user, slotId: req.params.slotId, tableNumber: req.body?.tableNumber })));
router.put('/votes/:applicationId', handle('PUT /api/coffee-votes/votes/:applicationId',
  (req) => saveVote({ user: req.user, applicationId: req.params.applicationId, patch: req.body ?? {} })));
router.get('/candidates/:applicationId', handle('GET /api/coffee-votes/candidates/:applicationId',
  (req) => getCandidateVotes({ user: req.user, applicationId: req.params.applicationId })));

router.get('/setup', requireAdmin, handle('GET /api/coffee-votes/setup', () => getSetup({})));
router.put('/settings', requireAdmin, handle('PUT /api/coffee-votes/settings',
  (req) => saveSettings({ user: req.user, input: req.body })));
router.put('/tables/:assignmentId', requireAdmin, handle('PUT /api/coffee-votes/tables/:assignmentId',
  (req) => setTable({ assignmentId: req.params.assignmentId, tableNumber: req.body?.tableNumber ?? null })));
router.post('/close', requireAdmin, handle('POST /api/coffee-votes/close', (req) => closeVoting({ user: req.user })));
router.post('/reopen', requireAdmin, handle('POST /api/coffee-votes/reopen', (req) => reopenVoting({ user: req.user })));
router.get('/results', requireAdmin, handle('GET /api/coffee-votes/results', () => getResults({})));
router.put('/discussion/:applicationId', requireAdmin, handle('PUT /api/coffee-votes/discussion/:applicationId',
  (req) => setDiscussion({ applicationId: req.params.applicationId, include: req.body?.include ?? null })));

export default router;
