import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import prisma from '../prismaClient.js';
import { requireAuth, requireAdmin, requireAdminOrMember } from '../middleware/auth.js';
import { getFormQuestions, getResponses } from '../services/google/forms.js';
import { toApplicantView } from '../services/applicantApplicationView.js';
import { getGroupMemberUsers, groupMemberUserInclude } from '../utils/groupMembers.js';
import config from '../config.js';
import { resolveCycleForRequest } from '../services/activeCycle.js';
import { claimLumaGuestsForCandidate } from '../services/luma/ingestGuests.js';
import { getCycleEventParticipation, getCycleReferrals } from '../services/applicationParticipation.js';
import { applicationParamGuard, redactLockedApplications } from '../utils/lockedRecords.js';
import { putResume, removeResume, resumeUploadLocation, storageErrorResponse } from '../services/resumeStorage.js';
import {
  documentSize,
  documentUrl,
  parseDocumentId,
  removeDocument,
  storePdfDocument,
} from '../services/applicationDocuments.js';

const router = express.Router();

export const MAX_MANUAL_PDF_BYTES = 10 * 1024 * 1024;
const MANUAL_PDF_LABELS = { resume: 'The resume', blindResume: 'The blind resume' };

// Every `:id` in this router is an application. A sealed one answers 423, and
// staff cannot write to their own. Param handlers run when a route matches, so
// this sees req.user from the router.use(requireAuth) further down.
router.param('id', applicationParamGuard);

// Test Google Form API connection
router.get('/test-google-api', async (req, res) => {
  try {
    console.log('Testing Google Form API connection...');
    
    // Test 1: Check if config is loaded
    if (!config.form || !config.form.id) {
      return res.status(500).json({ 
        error: 'Form configuration not found',
        config: {
          formConfigPath: process.env.FORM_CONFIG_PATH,
          formId: config.form?.id
        }
      });
    }

    const formId = config.form.id;
    console.log('Form ID:', formId);

    // Test 2: Test authentication first
    console.log('Testing Google authentication...');
    const { getGoogleAuthClient } = await import('../services/google/auth.js');
    const authClient = await getGoogleAuthClient();
    
    // Get service account info
    const credentials = await authClient.getCredentials();
    console.log('Service account email:', credentials.client_email);
    
    // Test 3: Try to get form questions with detailed error handling
    console.log('Testing form questions retrieval...');
    try {
      const questions = await getFormQuestions(formId);
      console.log('Questions retrieved:', questions.length);
    } catch (questionError) {
      console.error('Form questions error:', questionError);
      return res.status(500).json({
        error: 'Failed to get form questions',
        details: {
          message: questionError.message,
          code: questionError.code,
          status: questionError.status,
          suggestion: 'The service account may not have access to this specific form. Try sharing the form with the service account email.'
        },
        serviceAccount: credentials.client_email,
        formId: formId
      });
    }

    // Test 4: Try to get form responses
    console.log('Testing form responses retrieval...');
    try {
      const responses = await getResponses(formId);
      console.log('Responses retrieved:', responses.length);
    } catch (responseError) {
      console.error('Form responses error:', responseError);
      return res.status(500).json({
        error: 'Failed to get form responses',
        details: {
          message: responseError.message,
          code: responseError.code,
          status: responseError.status,
          suggestion: 'The service account may not have access to form responses. Make sure the form is shared with Editor permissions.'
        },
        serviceAccount: credentials.client_email,
        formId: formId
      });
    }

    // If we get here, both tests passed
    const questions = await getFormQuestions(formId);
    const responses = await getResponses(formId);

    res.json({
      success: true,
      message: 'Google Form API connection successful',
      formId: formId,
      serviceAccount: credentials.client_email,
      questionsCount: questions.length,
      responsesCount: responses.length,
      sampleQuestions: questions.slice(0, 3), // First 3 questions
      sampleResponses: responses.slice(0, 2)  // First 2 responses
    });

  } catch (error) {
    console.error('Google Form API test failed:', error);
    
    // Provide detailed error information
    let errorDetails = {
      message: error.message,
      code: error.code,
      status: error.status
    };

    // Add specific error handling for common issues
    if (error.code === 'ENOENT') {
      errorDetails.suggestion = 'Check if google-cloud-key.json file exists in the server directory';
    } else if (error.message.includes('invalid_grant')) {
      errorDetails.suggestion = 'Service account key may be invalid or expired';
    } else if (error.message.includes('not found')) {
      errorDetails.suggestion = 'Form ID may be incorrect or form may not exist';
    } else if (error.message.includes('permission')) {
      errorDetails.suggestion = 'Service account may not have proper permissions for this form';
    }

    res.status(500).json({
      error: 'Google Form API connection failed',
      details: errorDetails,
      config: {
        formConfigPath: process.env.FORM_CONFIG_PATH,
        gCloudKeyPath: process.env.GOOGLE_CLOUD_KEY_PATH,
        formId: config.form?.id
      }
    });
  }
});

// All routes below require authentication
router.use(requireAuth);

// Staff-only routes that named nothing beyond requireAuth, so any signed-in
// applicant could call them about anyone's application. Gated here, ahead of the
// routes themselves. GET /:id is admin-only, apart from the application's owner.
router.get('/', requireAdminOrMember);
router.get('/candidate/:candidateId/latest', requireAdminOrMember);
router.get('/:id/events', requireAdminOrMember);
router.all('/:id/referral', requireAdminOrMember);
router.all('/:id/referrals', requireAdminOrMember);

// The two PDFs an admin may attach while adding an application by hand. Held in
// memory so nothing is stored until the rest of the form has been checked.
const manualDocuments = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_MANUAL_PDF_BYTES, files: 2 },
  fileFilter(req, file, cb) {
    if (file.mimetype === 'application/pdf') cb(null, true);
    else cb(new Error(`${MANUAL_PDF_LABELS[file.fieldname] || 'That file'} must be a PDF`));
  },
}).fields([
  { name: 'resume', maxCount: 1 },
  { name: 'blindResume', maxCount: 1 },
]);

// Multer's own failures (too large, not a PDF) answer here; left to the error
// handler they would read as a 500. A JSON body passes straight through.
const acceptManualDocuments = (req, res, next) =>
  manualDocuments(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: `${MANUAL_PDF_LABELS[err.field] || 'Each file'} must be smaller than ${Math.round(MAX_MANUAL_PDF_BYTES / (1024 * 1024))}MB`,
      });
    }
    return res.status(400).json({ error: err.message || 'Upload failed' });
  });

// A multipart field arrives as text, a JSON one as itself.
const asBoolean = (value) => value === true || value === 'true';
const isPdf = (file) => file.buffer.subarray(0, 5).equals(Buffer.from('%PDF-'));

// Create manual application. Takes JSON, or multipart when it carries files:
// `resume` and `blindResume` (PDFs) in place of `resumeUrl` / `blindResumeUrl`.
// A video is uploaded first (POST /api/application-documents/video-uploads) and
// named here as `videoDocumentId`.
router.post('/manual', requireAdmin, acceptManualDocuments, async (req, res) => {
  // Files stored for this request, removed again if the application is not created.
  const stored = [];
  try {

    const {
      firstName,
      lastName,
      email,
      studentId,
      phoneNumber,
      graduationYear,
      isTransferStudent,
      priorCollegeYears,
      cumulativeGpa,
      majorGpa,
      major1,
      major2,
      gender,
      isFirstGeneration,
      headshotUrl,
      coverLetterUrl,
      shortAnswer,
      videoDocumentId,
      responseID,
      rawResponses
    } = req.body;
    let { resumeUrl, blindResumeUrl, videoUrl } = req.body;

    const resumeFile = req.files?.resume?.[0];
    const blindResumeFile = req.files?.blindResume?.[0];

    // Validate required fields
    const requiredFields = { firstName, lastName, email, studentId, phoneNumber, graduationYear, cumulativeGpa, major1, resumeUrl: resumeFile || resumeUrl, headshotUrl };
    const missingFields = Object.entries(requiredFields)
      .filter(([key, value]) => {
        // Special handling for cumulativeGpa - 0 is a valid value
        if (key === 'cumulativeGpa') {
          return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
        }
        // For other fields, check if they're falsy or empty strings
        return !value || (typeof value === 'string' && value.trim() === '');
      })
      .map(([key]) => (key === 'resumeUrl' ? 'resume' : key));

    if (missingFields.length > 0) {
      return res.status(400).json({
        error: `Missing required fields: ${missingFields.join(', ')}`
      });
    }

    // Trust the bytes, not the declared content type.
    for (const file of [resumeFile, blindResumeFile]) {
      if (file && !isPdf(file)) {
        return res.status(400).json({ error: `${MANUAL_PDF_LABELS[file.fieldname]} is not a readable PDF` });
      }
    }

    if (videoDocumentId) {
      // The id arrives in a request body, so it need not be one this server
      // issued, or one whose upload ever finished.
      const video = parseDocumentId(videoDocumentId);
      if (!video?.isVideo || (await documentSize(video.id)) === null) {
        return res.status(400).json({ error: 'The video did not finish uploading. Please choose it again.' });
      }
      videoUrl = documentUrl(video.id);
    }

    // Get the active recruiting cycle
    const activeCycle = await resolveCycleForRequest(prisma, req);

    if (!activeCycle) {
      return res.status(400).json({
        error: 'No active recruiting cycle found. Please create an active cycle first.'
      });
    }

    // Check if candidate already exists
    let candidate = await prisma.candidate.findUnique({
      where: { studentId }
    });

    // Create candidate if doesn't exist
    if (!candidate) {
      candidate = await prisma.candidate.create({
        data: {
          studentId,
          firstName,
          lastName,
          email
        }
      });
    }

    // The id is chosen here because an uploaded resume is filed under it.
    const applicationId = crypto.randomUUID();
    let resumeUpload = null;

    if (resumeFile) {
      const uploadId = crypto.randomUUID();
      const { relativePath, servedUrl } = resumeUploadLocation(applicationId, uploadId);
      await putResume(relativePath, resumeFile.buffer);
      stored.push(() => removeResume(relativePath));
      resumeUrl = servedUrl;
      // The resume's first version, so a later replacement keeps this one.
      resumeUpload = {
        id: uploadId,
        applicationId,
        storagePath: relativePath,
        sourceUrl: servedUrl,
        originalName: resumeFile.originalname || null,
        sizeBytes: resumeFile.size,
        uploadedById: req.user.id,
      };
    }

    if (blindResumeFile) {
      const documentId = await storePdfDocument(blindResumeFile.buffer);
      stored.push(() => removeDocument(documentId));
      blindResumeUrl = documentUrl(documentId);
    }

    // Create the application
    const applicationData = {
      id: applicationId,
      status: 'SUBMITTED',
      responseID: responseID || `manual-${applicationId}`,
      email,
      firstName,
      lastName,
      studentId,
      phoneNumber,
      graduationYear,
      isTransferStudent: asBoolean(isTransferStudent),
      priorCollegeYears,
      cumulativeGpa: parseFloat(cumulativeGpa),
      major1,
      major2,
      gender,
      isFirstGeneration: asBoolean(isFirstGeneration),
      resumeUrl,
      blindResumeUrl: blindResumeUrl || null,
      headshotUrl,
      coverLetterUrl,
      shortAnswer: shortAnswer?.trim() || null,
      videoUrl,
      rawResponses: rawResponses && typeof rawResponses === 'object' ? rawResponses : {},
      cycleId: activeCycle.id,
      candidateId: candidate.id
    };

    // Handle majorGpa - set to 0.00 if empty, otherwise parse the value
    if (majorGpa && majorGpa !== '') {
      applicationData.majorGpa = parseFloat(majorGpa);
    } else {
      applicationData.majorGpa = 0.00;
    }

    const [application] = await prisma.$transaction([
      prisma.application.create({ data: applicationData }),
      ...(resumeUpload ? [prisma.resumeUpload.create({ data: resumeUpload })] : []),
    ]);
    stored.length = 0;

    // Same as form sync: Luma registrations nobody could place are this
    // applicant's now. Best-effort - the application is already saved.
    try {
      await claimLumaGuestsForCandidate({ candidateId: candidate.id, email, studentId });
    } catch (lumaError) {
      console.error(`Failed to link Luma registrations for candidate id=${candidate.id}:`, lumaError);
    }

    res.status(201).json(application);
  } catch (error) {
    // Don't leave orphaned files behind if the application was not created. An
    // uploaded video is kept: the form still holds its id for the retry.
    await Promise.all(stored.map((remove) => remove().catch(() => {})));
    const storageFault = storageErrorResponse(error);
    if (storageFault) return res.status(storageFault.status).json(storageFault.body);
    console.error('Error creating manual application:', error);
    res.status(500).json({
      error: 'Failed to create application',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// Get all applications with average grades
router.get('/', async (req, res) => {
  try {
    // Pagination parameters
    const page = parseInt(req.query.page) || 1;
    const limit = Math.min(parseInt(req.query.limit) || 50, 200);
    const skip = (page - 1) * limit;

    // Search and filter parameters
    const search = req.query.search?.trim() || '';
    const { year, gender, firstGen, transfer, status: statusFilter, returning, eventAttendanceEventId } = req.query;

    // Optional: scope to active recruiting cycle if one exists
    const activeCycle = await resolveCycleForRequest(prisma, req);
    if (!activeCycle) {
      // When no active cycle, return empty list instead of all
      return res.json([]);
    }

    // Build where clause with filters
    const whereClause = { cycleId: activeCycle.id };

    // Add search filter (search by name or email)
    if (search) {
      // Split search into words for full name matching
      const searchWords = search.split(/\s+/).filter(word => word.length > 0);

      if (searchWords.length > 1) {
        // Multi-word search: match each word against first or last name
        whereClause.AND = searchWords.map(word => ({
          OR: [
            { firstName: { contains: word, mode: 'insensitive' } },
            { lastName: { contains: word, mode: 'insensitive' } }
          ]
        }));
      } else {
        // Single word search: match against first name, last name, or email
        whereClause.OR = [
          { firstName: { contains: search, mode: 'insensitive' } },
          { lastName: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } }
        ];
      }
    }

    // Add other filters
    if (year) whereClause.graduationYear = year;
    if (gender) whereClause.gender = gender;
    if (firstGen === 'true') whereClause.isFirstGeneration = true;
    if (firstGen === 'false') whereClause.isFirstGeneration = false;
    if (transfer === 'true') whereClause.isTransferStudent = true;
    if (transfer === 'false') whereClause.isTransferStudent = false;
    if (statusFilter) whereClause.status = statusFilter;

    // Event attendance filter (via candidate relation)
    if (eventAttendanceEventId) {
      whereClause.candidate = {
        ...(whereClause.candidate || {}),
        eventAttendance: { some: { eventId: eventAttendanceEventId } }
      };
    }

    // Returning is a computed value, so resolve it before count/pagination.
    // This keeps page sizes, totals, and page counts aligned with the filter.
    if (returning === 'true' || returning === 'false') {
      const matchingApplications = await prisma.application.findMany({
        where: whereClause,
        select: {
          id: true,
          candidateId: true,
          studentId: true
        }
      });

      const candidateIds = [...new Set(matchingApplications.map(app => app.candidateId).filter(Boolean))];
      const studentIds = [...new Set(matchingApplications.map(app => app.studentId).filter(Boolean))];

      const [pastAppCountsByCandidateId, pastAppCountsByStudentId] = await Promise.all([
        candidateIds.length > 0
          ? prisma.application.groupBy({
              by: ['candidateId'],
              where: {
                candidateId: { in: candidateIds },
                cycleId: { not: activeCycle.id }
              },
              _count: { id: true }
            })
          : [],
        studentIds.length > 0
          ? prisma.application.groupBy({
              by: ['studentId'],
              where: {
                studentId: { in: studentIds },
                cycleId: { not: activeCycle.id }
              },
              _count: { id: true }
            })
          : []
      ]);

      const pastAppCountMapByCandidateId = new Map(
        pastAppCountsByCandidateId.map(p => [p.candidateId, p._count.id])
      );
      const pastAppCountMapByStudentId = new Map(
        pastAppCountsByStudentId.map(p => [p.studentId, p._count.id])
      );

      const shouldReturnReturningApplicants = returning === 'true';
      const matchingApplicationIds = matchingApplications
        .filter(application => {
          let pastApplicationCount = 0;
          if (application.candidateId && pastAppCountMapByCandidateId.has(application.candidateId)) {
            pastApplicationCount = pastAppCountMapByCandidateId.get(application.candidateId);
          } else if (application.studentId && pastAppCountMapByStudentId.has(application.studentId)) {
            pastApplicationCount = pastAppCountMapByStudentId.get(application.studentId);
          }

          return shouldReturnReturningApplicants
            ? pastApplicationCount > 0
            : pastApplicationCount === 0;
        })
        .map(application => application.id);

      whereClause.id = { in: matchingApplicationIds };
    }

    // Get total count and paginated applications in parallel
    const [total, applications] = await Promise.all([
      prisma.application.count({ where: whereClause }),
      prisma.application.findMany({
        where: whereClause,
        orderBy: { submittedAt: 'desc' },
        skip,
        take: limit
      })
    ]);

    // Get grades only for the applications on this page
    const applicationIds = applications.map(app => app.id);
    const allGrades = await prisma.grade.findMany({
      where: { applicant: { in: applicationIds } }
    });

    // Get counts of past applications by candidateId (primary) and studentId (fallback)
    const candidateIds = [...new Set(applications.map(app => app.candidateId).filter(Boolean))];
    const studentIds = [...new Set(applications.map(app => app.studentId).filter(Boolean))];

    // Count by candidateId first (this is the proper relation)
    const pastAppCountsByCandidateId = await prisma.application.groupBy({
      by: ['candidateId'],
      where: {
        candidateId: { in: candidateIds },
        cycleId: { not: activeCycle.id }
      },
      _count: { id: true }
    });
    const pastAppCountMapByCandidateId = new Map(pastAppCountsByCandidateId.map(p => [p.candidateId, p._count.id]));

    // Also count by studentId as fallback for applications without candidateId
    const pastAppCountsByStudentId = await prisma.application.groupBy({
      by: ['studentId'],
      where: {
        studentId: { in: studentIds },
        cycleId: { not: activeCycle.id }
      },
      _count: { id: true }
    });
    const pastAppCountMapByStudentId = new Map(pastAppCountsByStudentId.map(p => [p.studentId, p._count.id]));

    // Calculate average grades for each application
    const applicationsWithAverages = await Promise.all(applications.map(async (application) => {
      // Find grades for this application
      const appGrades = allGrades.filter(grade => grade.applicant === application.id);

      // Filter out null grades and convert string grades to numbers
      const resumeGrades = appGrades
        .filter(g => g.resume !== null && g.resume !== undefined)
        .map(g => parseFloat(g.resume));

      const videoGrades = appGrades
        .filter(g => g.video !== null && g.video !== undefined)
        .map(g => parseFloat(g.video));

      const coverLetterGrades = appGrades
        .filter(g => g.cover_letter !== null && g.cover_letter !== undefined)
        .map(g => parseFloat(g.cover_letter));

      // Calculate averages
      const avgResume = resumeGrades.length > 0 ?
        (resumeGrades.reduce((a, b) => a + b, 0) / resumeGrades.length).toFixed(1) : null;

      const avgVideo = videoGrades.length > 0 ?
        (videoGrades.reduce((a, b) => a + b, 0) / videoGrades.length).toFixed(1) : null;

      const avgCoverLetter = coverLetterGrades.length > 0 ?
        (coverLetterGrades.reduce((a, b) => a + b, 0) / coverLetterGrades.length).toFixed(1) : null;

      // Calculate overall average if at least one grade exists
      const allGradeValues = [...resumeGrades, ...videoGrades, ...coverLetterGrades];
      const overallAverage = allGradeValues.length > 0 ?
        (allGradeValues.reduce((a, b) => a + b, 0) / allGradeValues.length).toFixed(1) : null;

      // Get past application count - prefer candidateId (proper relation), fallback to studentId
      let pastApplicationCount = 0;
      if (application.candidateId && pastAppCountMapByCandidateId.has(application.candidateId)) {
        pastApplicationCount = pastAppCountMapByCandidateId.get(application.candidateId);
      } else if (application.studentId && pastAppCountMapByStudentId.has(application.studentId)) {
        pastApplicationCount = pastAppCountMapByStudentId.get(application.studentId);
      }

      // Return application with average grades and returning applicant info
      return {
        ...application,
        averageGrades: {
          resume: avgResume,
          video: avgVideo,
          cover_letter: avgCoverLetter,
          overall: overallAverage
        },
        pastApplicationCount,
        isReturningApplicant: pastApplicationCount > 0
      };
    }));

    // Attach review team members for each application
    const candidateIdsForTeams = [...new Set(applications.map(app => app.candidateId).filter(Boolean))];
    const assignedGroupIdsForCandidates = candidateIdsForTeams.length > 0
      ? await prisma.candidate.findMany({
          where: { id: { in: candidateIdsForTeams } },
          select: { id: true, assignedGroupId: true }
        })
      : [];
    const candidateGroupMap = new Map(assignedGroupIdsForCandidates.map(c => [c.id, c.assignedGroupId]));
    const groupIdsForTeams = [...new Set(assignedGroupIdsForCandidates.map(c => c.assignedGroupId).filter(Boolean))];

    // assignedGroupId lives on the candidate and survives into later cycles, but a
    // team belongs to one cycle: a returning applicant would show last cycle's team.
    const reviewTeams = groupIdsForTeams.length > 0
      ? await prisma.groups.findMany({
          where: { id: { in: groupIdsForTeams }, cycleId: activeCycle.id },
          include: groupMemberUserInclude
        })
      : [];
    const reviewTeamMap = new Map(reviewTeams.map(team => {
      const members = getGroupMemberUsers(team);
      return [team.id, {
        id: team.id,
        name: team.name || `Team ${team.id.slice(-4)}`,
        members
      }];
    }));

    const applicationsWithTeams = applicationsWithAverages.map(application => {
      const assignedGroupId = candidateGroupMap.get(application.candidateId);
      const reviewTeam = assignedGroupId ? reviewTeamMap.get(assignedGroupId) || null : null;
      return { ...application, reviewTeam };
    });

    // Return with pagination metadata
    const totalPages = Math.ceil(total / limit);
    res.json({
      data: await redactLockedApplications(req, applicationsWithTeams),
      pagination: {
        page,
        limit,
        total,
        totalPages,
        hasNextPage: page < totalPages,
        hasPrevPage: page > 1
      }
    });
  } catch (error) {
    console.error('Error fetching applications:', error);
    res.status(500).json({ error: 'Failed to fetch applications' });
  }
});

// Comments: list for an application
router.get('/:id/comments', requireAdminOrMember, async (req, res) => {
  try {
    const { id } = req.params;
    const comments = await prisma.comment.findMany({
      where: { applicationId: id },
      orderBy: { createdAt: 'desc' },
      include: { user: { select: { id: true, email: true, fullName: true, profileImage: true } } }
    });
    res.json(comments);
  } catch (error) {
    console.error('Error fetching comments:', error);
    res.status(500).json({ error: 'Failed to fetch comments' });
  }
});

// Get latest grades for an application and user (for the old grading system compatibility)
router.get('/:id/grades/latest', requireAdminOrMember, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.id;

    // Get the application to find the candidate ID
    const application = await prisma.application.findUnique({
      where: { id },
      select: { candidateId: true }
    });

    if (!application || !application.candidateId) {
      return res.status(404).json({ error: 'Application not found or not linked to a candidate' });
    }

    // Get the latest resume score for this candidate and user
    const resumeScore = await prisma.resumeScore.findFirst({
      where: {
        candidateId: application.candidateId,
        evaluatorId: userId
      },
      orderBy: { createdAt: 'desc' }
    });

    if (!resumeScore) {
      return res.status(404).json({ error: 'No grades found for this application and user' });
    }

    // Convert to the old format for compatibility
    // Resume is the average of all three scores (0-10), video and cover letter are separate 0-10 scores
    res.json({
      resume: ((resumeScore.scoreOne || 0) + (resumeScore.scoreTwo || 0) + (resumeScore.scoreThree || 0)) / 3, // Average of all three categories
      video: resumeScore.scoreTwo, // Using scoreTwo as video for compatibility
      cover_letter: resumeScore.scoreThree, // Using scoreThree as cover letter for compatibility
      createdAt: resumeScore.createdAt
    });
  } catch (error) {
    console.error('Error fetching latest grades:', error);
    res.status(500).json({ error: 'Failed to fetch latest grades' });
  }
});

// Get average grades for an application (for the old grading system compatibility)
router.get('/:id/grades/average', requireAdminOrMember, async (req, res) => {
  try {
    const { id } = req.params;

    // Get the application to find the candidate ID
    const application = await prisma.application.findUnique({
      where: { id },
      select: { candidateId: true }
    });

    if (!application || !application.candidateId) {
      return res.status(404).json({ 
        error: 'Application not found or not linked to a candidate',
        averages: {
          resume: 0,
          video: 0,
          cover_letter: 0,
          total: 0,
          count: 0
        }
      });
    }

    // Get all resume scores for this candidate
    const resumeScores = await prisma.resumeScore.findMany({
      where: { candidateId: application.candidateId }
    });

    if (resumeScores.length === 0) {
      return res.status(404).json({ 
        error: 'No grades found for this application',
        averages: {
          resume: 0,
          video: 0,
          cover_letter: 0,
          total: 0,
          count: 0
        }
      });
    }

    // Calculate averages from resume scores
    const validScores = resumeScores.filter(score => score.overallScore !== null);
    
    // Resume is average of all three categories (0-10), video and cover letter are separate (0-10)
    const avgResume = validScores.length > 0 ? 
      (validScores.reduce((sum, score) => {
        const avgResume = (parseFloat(score.scoreOne || 0) + parseFloat(score.scoreTwo || 0) + parseFloat(score.scoreThree || 0)) / 3;
        return sum + avgResume;
      }, 0) / validScores.length).toFixed(1) : 0;
    
    const avgVideo = validScores.length > 0 ? 
      (validScores.reduce((sum, score) => sum + parseFloat(score.scoreTwo || 0), 0) / validScores.length).toFixed(1) : 0;
    
    const avgCoverLetter = validScores.length > 0 ? 
      (validScores.reduce((sum, score) => sum + parseFloat(score.scoreThree || 0), 0) / validScores.length).toFixed(1) : 0;
    
    const avgTotal = validScores.length > 0 ? 
      (validScores.reduce((sum, score) => sum + parseFloat(score.overallScore || 0), 0) / validScores.length).toFixed(1) : 0;

    res.json({
      resume: parseFloat(avgResume),
      video: parseFloat(avgVideo),
      cover_letter: parseFloat(avgCoverLetter),
      total: parseFloat(avgTotal),
      count: validScores.length
    });
  } catch (error) {
    console.error('Error fetching average grades:', error);
    res.status(500).json({ error: 'Failed to fetch average grades' });
  }
});

// Save grades for an application (for the old grading system compatibility)
router.post('/:id/grades', requireAdminOrMember, async (req, res) => {
  try {
    const { id } = req.params;
    const userId = req.user.id;
    const { resume_grade, video_grade, cover_letter_grade } = req.body;

    // Get the application to find the candidate ID
    const application = await prisma.application.findUnique({
      where: { id },
      select: { candidateId: true }
    });

    if (!application || !application.candidateId) {
      return res.status(404).json({ error: 'Application not found or not linked to a candidate' });
    }

    // Check if a score already exists for this candidate and user
    const existingScore = await prisma.resumeScore.findFirst({
      where: {
        candidateId: application.candidateId,
        evaluatorId: userId
      }
    });

    // Calculate overall score
    const scores = [resume_grade, video_grade, cover_letter_grade].filter(score => score !== null && score !== undefined);
    const overallScore = scores.length > 0 ? scores.reduce((sum, score) => sum + score, 0) / scores.length : 0;

    let resumeScore;
    if (existingScore) {
      // Update existing score
      resumeScore = await prisma.resumeScore.update({
        where: { id: existingScore.id },
        data: {
          overallScore,
          scoreOne: resume_grade,
          scoreTwo: video_grade,
          scoreThree: cover_letter_grade,
          status: 'completed'
        }
      });
    } else {
      // Create new score
      resumeScore = await prisma.resumeScore.create({
        data: {
          candidateId: application.candidateId,
          evaluatorId: userId,
          overallScore,
          scoreOne: resume_grade,
          scoreTwo: video_grade,
          scoreThree: cover_letter_grade,
          status: 'completed'
        }
      });
    }

    res.json(resumeScore);
  } catch (error) {
    console.error('Error saving grades:', error);
    res.status(500).json({ error: 'Failed to save grades' });
  }
});

// Comments: add to an application
router.post('/:id/comments', requireAdminOrMember, async (req, res) => {
  try {
    const { id } = req.params;
    const { content } = req.body;
    if (!content || !content.trim()) {
      return res.status(400).json({ error: 'Content is required' });
    }
    const created = await prisma.comment.create({
      data: {
        applicationId: id,
        userId: req.user.id,
        content: content.trim(),
      }
    });
    res.status(201).json(created);
  } catch (error) {
    console.error('Error creating comment:', error);
    res.status(500).json({ error: 'Failed to create comment' });
  }
});

// Get all applications for the current user (candidate)
router.get('/my-applications', requireAuth, async (req, res) => {
  try {
    const userId = req.user.id;
    console.log('Fetching applications for user:', userId);

    // First, get the user to find their studentId
    const user = await prisma.user.findUnique({
      where: { id: userId },
      select: { studentId: true, email: true, fullName: true, profileImage: true }
    });

    console.log('User found:', user);

    if (!user || !user.studentId) {
      console.log('No user or studentId found for user:', userId);
      return res.status(404).json({ 
        error: 'User not found or no studentId associated',
        details: {
          userId,
          hasUser: !!user,
          hasStudentId: user ? !!user.studentId : false
        }
      });
    }

    // Directly query applications table by studentId
    // Convert user.studentId to string since applications table stores it as string
    const applications = await prisma.application.findMany({
      where: { 
        studentId: user.studentId.toString()
      },
      include: {
        cycle: {
          select: {
            id: true,
            name: true,
            isActive: true,
            startDate: true,
            endDate: true
          }
        }
      },
      orderBy: { submittedAt: 'desc' }
    });

    console.log(`Found ${applications.length} applications for studentId: ${user.studentId}`);

    // If no applications found, let's check what studentIds exist in the applications table
    if (applications.length === 0) {
      const allStudentIds = await prisma.application.findMany({
        select: { studentId: true },
        distinct: ['studentId']
      });
      console.log('Available studentIds in applications table:', allStudentIds.map(app => app.studentId));
    }

    // A member's own applications are part of their sealed record too.
    res.json(await toApplicantView(await redactLockedApplications(req, applications)));
  } catch (error) {
    console.error('Error fetching user applications:', error);
    res.status(500).json({ 
      error: 'Failed to fetch user applications',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// Get single application by ID
router.get('/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const application = await prisma.application.findUnique({
      where: { id },
      include: {
        comments: {
          orderBy: { createdAt: 'desc' },
          include: { user: { select: { id: true, email: true, fullName: true, profileImage: true } } }
        },
        candidate: {
          select: {
            id: true,
            studentId: true,
            firstName: true,
            lastName: true,
            email: true
          }
        },
        cycle: {
          select: {
            id: true,
            name: true
          }
        }
      }
    });

    if (!application) {
      return res.status(404).json({ error: 'Application not found' });
    }

    // Admins, and the applicant themselves. Members review applications from
    // /candidates (GET /api/member/all-applications) and have no detail page,
    // so a member reads only an application of their own, like anyone else.
    if (req.user.role !== 'ADMIN') {
      const ownsByEmail = req.user.email && (
        application.email === req.user.email ||
        application.candidate?.email === req.user.email
      );
      const ownsByStudentId = req.user.studentId && (
        application.studentId === req.user.studentId ||
        application.candidate?.studentId === req.user.studentId
      );
      if (!ownsByEmail && !ownsByStudentId) {
        return res.status(403).json({ error: 'Forbidden' });
      }
    }

    // Everyone past the check above who is not an admin is the applicant, member
    // or not. They get the applicant's view: no decisions, comments or history.
    if (req.user.role !== 'ADMIN') {
      const [view] = await toApplicantView([application]);
      return res.json(view);
    }

    // Fetch past applications for this applicant (excluding current application)
    // Prefer candidateId (proper relation) with fallback to studentId
    let pastApplications = [];
    if (application.candidateId) {
      // Use candidateId - this is the proper relation
      pastApplications = await prisma.application.findMany({
        where: {
          candidateId: application.candidateId,
          id: { not: id }
        },
        include: {
          cycle: {
            select: {
              id: true,
              name: true
            }
          }
        },
        orderBy: { submittedAt: 'desc' }
      });
    } else if (application.studentId) {
      // Fallback to studentId if no candidateId
      pastApplications = await prisma.application.findMany({
        where: {
          studentId: application.studentId,
          id: { not: id }
        },
        include: {
          cycle: {
            select: {
              id: true,
              name: true
            }
          }
        },
        orderBy: { submittedAt: 'desc' }
      });
    }

    res.json({ ...application, pastApplications });
  } catch (error) {
    console.error('Error fetching application:', error);
    console.error('Error details:', error.message, error.stack);
    res.status(500).json({ error: 'Failed to fetch application', details: process.env.NODE_ENV === 'development' ? error.message : undefined });
  }
});

// Get current user's ID
router.get('/current-user/id', (req, res) => {
  try {
    if (!req.user || !req.user.id) {
      return res.status(401).json({ error: 'User not authenticated' });
    }
    res.json({ userId: req.user.id });
  } catch (error) {
    console.error('Error getting user ID:', error);
    res.status(500).json({ error: 'Failed to get user ID' });
  }
});

// Get latest application ID for a candidate
router.get('/candidate/:candidateId/latest', requireAuth, async (req, res) => {
  try {
    const { candidateId } = req.params;

    // Find the latest application for this candidate
    const latestApplication = await prisma.application.findFirst({
      where: { candidateId },
      orderBy: { submittedAt: 'desc' },
      select: { id: true }
    });

    if (!latestApplication) {
      return res.status(404).json({ error: 'No application found for this candidate' });
    }

    res.json({ applicationId: latestApplication.id });
  } catch (error) {
    console.error('Error fetching latest application for candidate:', error);
    res.status(500).json({ 
      error: 'Failed to fetch latest application for candidate',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// Get events and attendance for a specific application's cycle
router.get('/:id/events', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;

    // Get the application with cycle information
    const application = await prisma.application.findUnique({
      where: { id },
      select: {
        cycleId: true,
        candidateId: true,
        studentId: true,
        candidate: {
          select: {
            studentId: true
          }
        },
        cycle: {
          select: {
            id: true,
            isActive: true,
            startDate: true,
            endDate: true
          }
        }
      }
    });

    if (!application) {
      return res.status(404).json({ error: 'Application not found' });
    }

    const participation = await getCycleEventParticipation({
      cycleId: application.cycleId,
      candidateId: application.candidateId,
      studentId: application.candidate?.studentId || application.studentId,
      cycleStartDate: application.cycle?.startDate,
      cycleEndDate: application.cycle?.endDate
    });

    res.json(participation);

  } catch (error) {
    console.error('Error fetching events for application:', error);
    res.status(500).json({ 
      error: 'Failed to fetch events for application',
      details: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// Referral endpoints
//
// Two ways a referral gets here, one list out. `/:id/referral` (singular) is
// the manual add on this page and still owns exactly one MANUAL referral per
// candidate per cycle. `/:id/referrals` (plural) is what the page reads: every
// referral for this person in this cycle, including ones a member submitted by
// name before the application existed and form sync later claimed.

// All referrals for an application's candidate in its cycle
router.get('/:id/referrals', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;

    const application = await prisma.application.findUnique({
      where: { id },
      select: { candidateId: true, cycleId: true }
    });

    if (!application || !application.candidateId) {
      return res.status(404).json({ error: 'Application not found' });
    }

    const referrals = await getCycleReferrals({
      candidateId: application.candidateId,
      cycleId: application.cycleId
    });

    res.json(referrals);
  } catch (error) {
    console.error('Error fetching referrals:', error);
    res.status(500).json({ error: 'Failed to fetch referrals' });
  }
});

// Get referral for an application
router.get('/:id/referral', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;

    // Get the application to find the candidate ID and cycle ID
    const application = await prisma.application.findUnique({
      where: { id },
      select: { candidateId: true, cycleId: true }
    });

    if (!application || !application.candidateId) {
      return res.status(404).json({ error: 'Application not found' });
    }

    // Scoped to MANUAL so this reads back exactly what the POST and DELETE
    // below manage. Without the filter it could return a member's submission,
    // which those two will not touch. Use `/:id/referrals` for the full list.
    const referral = await prisma.referral.findFirst({
      where: {
        candidateId: application.candidateId,
        cycleId: application.cycleId,
        source: 'MANUAL'
      }
    });

    res.json(referral);
  } catch (error) {
    console.error('Error fetching referral:', error);
    res.status(500).json({ error: 'Failed to fetch referral' });
  }
});

// Add referral for an application
router.post('/:id/referral', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;
    const { referrerName, relationship } = req.body;

    if (!referrerName || !relationship) {
      return res.status(400).json({ error: 'Referrer name and relationship are required' });
    }

    // Get the application to find the candidate ID and cycle ID
    const application = await prisma.application.findUnique({
      where: { id },
      select: { candidateId: true, cycleId: true }
    });

    if (!application || !application.candidateId) {
      return res.status(404).json({ error: 'Application not found' });
    }

    // One manual referral per candidate per cycle, as before. Referrals a
    // member submitted by name and sync later claimed are not counted here:
    // they arrived by a different door and must not block this one.
    const existingReferral = await prisma.referral.findFirst({
      where: {
        candidateId: application.candidateId,
        cycleId: application.cycleId,
        source: 'MANUAL'
      }
    });

    if (existingReferral) {
      return res.status(400).json({ error: 'This application already has a manually added referral' });
    }

    // Create the referral with cycle association
    const referral = await prisma.referral.create({
      data: {
        referrerName,
        relationship,
        source: 'MANUAL',
        referredByUserId: req.user?.id ?? null,
        candidateId: application.candidateId,
        cycleId: application.cycleId
      }
    });

    res.json(referral);
  } catch (error) {
    console.error('Error creating referral:', error);
    res.status(500).json({ error: 'Failed to create referral' });
  }
});

// Remove referral for an application
router.delete('/:id/referral', requireAuth, async (req, res) => {
  try {
    const { id } = req.params;

    // Get the application to find the candidate ID and cycle ID
    const application = await prisma.application.findUnique({
      where: { id },
      select: { candidateId: true, cycleId: true }
    });

    if (!application || !application.candidateId) {
      return res.status(404).json({ error: 'Application not found' });
    }

    // Only the manual referral, and only in this cycle. A referral a member
    // submitted before this person applied is that member's submission, not
    // this page's to throw away.
    const deletedReferral = await prisma.referral.deleteMany({
      where: {
        candidateId: application.candidateId,
        cycleId: application.cycleId,
        source: 'MANUAL'
      }
    });

    if (deletedReferral.count === 0) {
      return res.status(404).json({ error: 'No manually added referral found for this application' });
    }

    res.json({ message: 'Referral removed successfully' });
  } catch (error) {
    console.error('Error removing referral:', error);
    res.status(500).json({ error: 'Failed to remove referral' });
  }
});

export default router; 
 
