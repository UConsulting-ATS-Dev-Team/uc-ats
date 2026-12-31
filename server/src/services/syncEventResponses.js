import prisma from '../prismaClient.js'; 
import { getResponses, getFormQuestions } from './google/forms.js'
import { extractFormIdFromUrl } from '../utils/formUtils.js'
import { formQuestions } from '../utils/eventFormNames.js'
import { transformEventFormResponse, createDynamicEventMapping } from '../utils/eventDataMapper.js'
import { sendRSVPConfirmation, sendAttendanceConfirmation, formatEventDate } from './emailNotifications.js'
import { sendSignupConfirmations } from './eventEmailSettings.js'
import { findOrCreateEventCandidate } from './eventCandidates.js'

// Whether this sync sends confirmation emails is a switch, not a constant:
// `sendSignupConfirmations()` (services/eventEmailSettings.js), which an admin
// flips on the Events page and which is **off by default**.
//
// It was turned off while sign-ups ran through Luma, which sent its own. Events
// are back on Google Forms, so nothing else confirms a sign-up while it is off.
//
// The setting is read once per sync run rather than per response, so a whole
// run agrees with itself about whether it is sending.
//
// The member in-app RSVP confirmation (PUT /api/member/events/:eventId/rsvp) is
// not covered by this switch and always sends.

// A form's questions, which say which answer is the name. Only a new candidate
// needs one, so a form whose questions cannot be read still records everybody
// already known; the rest are counted as errors and retried on the next sync.
async function readQuestions(formId, newResponses) {
  if (newResponses.length === 0) return [];
  try {
    return formQuestions(await getFormQuestions(formId));
  } catch (error) {
    console.error(`Could not read the questions of form ${formId}:`, error.message);
    return [];
  }
}

// Transform event form responses using configuration-based mapping
function transformEventResponse(response, eventId, formType, questions) {
  try {
    // Try to use configuration-based transformation first
    return transformEventFormResponse(response, formType, eventId);
  } catch (configError) {
    console.warn(`Configuration-based transformation failed for ${formType}, falling back to dynamic mapping:`, configError.message);
    
    // Fallback to dynamic mapping if config is missing or incomplete
    return createDynamicEventMapping(response, eventId, formType, questions);
  }
}

// Sync attendance responses for a specific event
export async function syncEventAttendance(eventId) {
  try {
    console.log(`Syncing attendance for event ${eventId}...`);

    // Get the event with its attendance form URL
    const event = await prisma.events.findUnique({
      where: { id: eventId }
    });

    if (!event) {
      throw new Error(`Event not found: ${eventId}`);
    }

    if (!event.attendanceForm) {
      console.warn(`Event ${eventId} has no attendance form URL. Skipping sync.`);
      return { processed: 0, errors: 0 };
    }

    // Once per run, not once per response, so a whole run agrees with itself
    // about whether it is sending.
    const sendConfirmations = await sendSignupConfirmations();

    const formId = extractFormIdFromUrl(event.attendanceForm);
    if (!formId) {
      console.warn(`Invalid attendance form URL for event ${eventId}: ${event.attendanceForm}`);
      return { processed: 0, errors: 0 };
    }

    console.log(`Fetching responses from attendance form: ${formId}`);
    const responses = await getResponses(formId);

    // Attendance responses already recorded. Looked up by id across every event, not
    // just this one: responseId is unique, so a form linked on two events (a
    // copied event keeps its links) belongs to whichever recorded it first.
    const existingResponseIds = new Set(
      (await prisma.eventAttendance.findMany({
        where: { responseId: { in: responses.map(r => r.responseId) } },
        select: { responseId: true }
      })).map(r => r.responseId)
    );

    // Filter out responses that are already processed
    const newResponses = responses.filter(response => !existingResponseIds.has(response.responseId));
    console.log(`Found ${newResponses.length} new attendance responses to process`);
    const questions = await readQuestions(formId, newResponses);

    let successCount = 0;
    let errorCount = 0;
    let totalProcessed = 0;
    let skippedCount = 0;

    for (const response of newResponses) {
      totalProcessed++; // Count every response we attempt to process
      try {
        const transformedData = transformEventResponse(response, eventId, 'attendance', questions);
        
        // UID, then email, then a new candidate (eventCandidates.js).
        const candidate = await findOrCreateEventCandidate(transformedData);
        if (!candidate) {
          console.warn(`No candidate matches attendance response ${response.responseId}, and it lacks the UID, email or name needed to create one`);
          errorCount++;
          continue;
        }

        // One attendance row per candidate per event. A second form response,
        // or a check-in recorded back when events ran on Luma, already counts.
        //
        // A skipped response keeps no row of its own, and a response counts as
        // processed only by the id stored on a row, so this one comes back on
        // every sync. Counting it apart from the work done keeps that visible
        // instead of inflating the processed count forever.
        const existingAttendance = await prisma.eventAttendance.findUnique({
          where: { eventId_candidateId: { eventId, candidateId: candidate.id } }
        });
        if (existingAttendance) {
          skippedCount++;
          continue;
        }

        // Create attendance record
        await prisma.eventAttendance.create({
          data: {
            responseId: transformedData.responseId,
            eventId: eventId,
            candidateId: candidate.id
          }
        });

        if (sendConfirmations) {
          try {
            const candidateName = `${candidate.firstName}${candidate.lastName ? ` ${candidate.lastName}` : ''}`;
            await sendAttendanceConfirmation(
              candidate.email,
              candidateName,
              event.eventName,
              formatEventDate(event.eventStartDate),
              event.eventLocation
            );
          } catch (emailError) {
            console.error('Error sending attendance confirmation email:', emailError);
            // Don't fail the sync if email fails
          }
        }

        successCount++;
      } catch (error) {
        console.error(`Error processing attendance response ${response.responseId}:`, error);
        errorCount++;
      }
    }

    console.log(`Attendance sync complete for event ${eventId}: ${totalProcessed} processed, ${skippedCount} already recorded, ${errorCount} errors`);
    return { processed: totalProcessed, skipped: skippedCount, errors: errorCount };
    
  } catch (error) {
    console.error(`Error syncing attendance for event ${eventId}:`, error);
    throw error;
  }
}

// Sync RSVP responses for a specific event
export async function syncEventRSVP(eventId) {
  try {
    console.log(`Syncing RSVP for event ${eventId}...`);

    // Get the event with its RSVP form URL
    const event = await prisma.events.findUnique({
      where: { id: eventId }
    });

    if (!event) {
      throw new Error(`Event not found: ${eventId}`);
    }

    if (!event.rsvpForm) {
      console.warn(`Event ${eventId} has no RSVP form URL. Skipping sync.`);
      return { processed: 0, errors: 0 };
    }

    // Once per run, not once per response, so a whole run agrees with itself
    // about whether it is sending.
    const sendConfirmations = await sendSignupConfirmations();

    const formId = extractFormIdFromUrl(event.rsvpForm);
    if (!formId) {
      console.warn(`Invalid RSVP form URL for event ${eventId}: ${event.rsvpForm}`);
      return { processed: 0, errors: 0 };
    }

    console.log(`Fetching responses from RSVP form: ${formId}`);
    const responses = await getResponses(formId);

    // RSVP responses already recorded. Looked up by id across every event, not
    // just this one: responseId is unique, so a form linked on two events (a
    // copied event keeps its links) belongs to whichever recorded it first.
    const existingResponseIds = new Set(
      (await prisma.eventRsvp.findMany({
        where: { responseId: { in: responses.map(r => r.responseId) } },
        select: { responseId: true }
      })).map(r => r.responseId)
    );

    // Filter out responses that are already processed
    const newResponses = responses.filter(response => !existingResponseIds.has(response.responseId));
    console.log(`Found ${newResponses.length} new RSVP responses to process`);
    const questions = await readQuestions(formId, newResponses);

    let successCount = 0;
    let errorCount = 0;
    let totalProcessed = 0;
    let skippedCount = 0;

    for (const response of newResponses) {
      totalProcessed++; // Count every response we attempt to process
      try {
        const transformedData = transformEventResponse(response, eventId, 'rsvp', questions);
        
        // UID, then email, then a new candidate (eventCandidates.js).
        const candidate = await findOrCreateEventCandidate(transformedData);
        if (!candidate) {
          console.warn(`No candidate matches RSVP response ${response.responseId}, and it lacks the UID, email or name needed to create one`);
          errorCount++;
          continue;
        }

        // One RSVP per candidate per event; see the attendance sync above.
        //
        // A skipped response keeps no row of its own, and a response counts as
        // processed only by the id stored on a row, so this one comes back on
        // every sync. Counting it apart from the work done keeps that visible
        // instead of inflating the processed count forever.
        const existingRsvp = await prisma.eventRsvp.findUnique({
          where: { eventId_candidateId: { eventId, candidateId: candidate.id } }
        });
        if (existingRsvp) {
          skippedCount++;
          continue;
        }

        // Create RSVP record
        await prisma.eventRsvp.create({
          data: {
            responseId: transformedData.responseId,
            eventId: eventId,
            candidateId: candidate.id
          }
        });

        if (sendConfirmations) {
          try {
            const candidateName = `${candidate.firstName}${candidate.lastName ? ` ${candidate.lastName}` : ''}`;
            await sendRSVPConfirmation(
              candidate.email,
              candidateName,
              event.eventName,
              formatEventDate(event.eventStartDate),
              event.eventLocation,
              // Carries the calendar invite. The RSVP arrives through a Google
              // Form rather than a request, so when this is switched on it is
              // the one message that reaches the candidate about it - the date
              // has to leave with something they can add.
              event
            );
          } catch (emailError) {
            console.error('Error sending RSVP confirmation email:', emailError);
            // Don't fail the sync if email fails
          }
        }

        successCount++;
      } catch (error) {
        console.error(`Error processing RSVP response ${response.responseId}:`, error);
        errorCount++;
      }
    }

    console.log(`RSVP sync complete for event ${eventId}: ${totalProcessed} processed, ${skippedCount} already recorded, ${errorCount} errors`);
    return { processed: totalProcessed, skipped: skippedCount, errors: errorCount };
    
  } catch (error) {
    console.error(`Error syncing RSVP for event ${eventId}:`, error);
    throw error;
  }
}

// Sync member RSVP responses for a specific event
export async function syncMemberEventRSVP(eventId) {
  try {
    console.log(`Syncing member RSVP for event ${eventId}...`);

    // Get the event with its member RSVP form URL
    const event = await prisma.events.findUnique({
      where: { id: eventId }
    });

    if (!event) {
      throw new Error(`Event not found: ${eventId}`);
    }

    if (!event.memberRsvpUrl) {
      console.warn(`Event ${eventId} has no member RSVP form URL. Skipping sync.`);
      return { processed: 0, errors: 0 };
    }

    const formId = extractFormIdFromUrl(event.memberRsvpUrl);
    if (!formId) {
      console.warn(`Invalid member RSVP form URL for event ${eventId}: ${event.memberRsvpUrl}`);
      return { processed: 0, errors: 0 };
    }

    console.log(`Fetching responses from member RSVP form: ${formId}`);
    const responses = await getResponses(formId);

    // Member RSVP responses already recorded. Looked up by id across every event, not
    // just this one: responseId is unique, so a form linked on two events (a
    // copied event keeps its links) belongs to whichever recorded it first.
    const existingResponseIds = new Set(
      (await prisma.memberEventRsvp.findMany({
        where: { responseId: { in: responses.map(r => r.responseId) } },
        select: { responseId: true }
      })).map(r => r.responseId)
    );

    // Filter out responses that are already processed
    const newResponses = responses.filter(response => !existingResponseIds.has(response.responseId));
    console.log(`Found ${newResponses.length} new member RSVP responses to process`);

    let successCount = 0;
    let errorCount = 0;
    let totalProcessed = 0;
    let skippedCount = 0;

    for (const response of newResponses) {
      totalProcessed++; // Count every response we attempt to process
      
      try {
        const transformedData = transformEventResponse(response, eventId, 'member-rsvp');
        
        // Find the member by student ID or email
        let member = null;
        if (transformedData.studentId) {
          member = await prisma.user.findUnique({
            where: { studentId: transformedData.studentId }
          });
        }
        
        if (!member && transformedData.email) {
          member = await prisma.user.findUnique({
            where: { email: transformedData.email }
          });
        }

        if (!member) {
          console.warn(`Member not found for RSVP response ${response.responseId}`);
          errorCount++;
          continue; // Still count as processed, but as an error
        }

        // One RSVP per member per event; see the attendance sync above.
        //
        // A skipped response keeps no row of its own, and a response counts as
        // processed only by the id stored on a row, so this one comes back on
        // every sync. Counting it apart from the work done keeps that visible
        // instead of inflating the processed count forever.
        const existingMemberRsvp = await prisma.memberEventRsvp.findUnique({
          where: { eventId_memberId: { eventId, memberId: member.id } }
        });
        if (existingMemberRsvp) {
          skippedCount++;
          continue;
        }

        // Create member RSVP record
        await prisma.memberEventRsvp.create({
          data: {
            responseId: transformedData.responseId,
            eventId: eventId,
            memberId: member.id
          }
        });

        // No confirmation email goes out from this form path. A member who
        // RSVPs in the app (PUT /api/member/events/:eventId/rsvp) gets one,
        // with the calendar invite.

        successCount++;
        console.log(`Successfully processed member RSVP response ${transformedData.responseId} for member ${member.id}`);

      } catch (error) {
        console.error(`Error processing member RSVP response ${response.responseId}:`, error);
        errorCount++;
      }
    }

    console.log(`Member RSVP sync completed for event ${eventId}: ${totalProcessed} processed, ${skippedCount} already recorded, ${errorCount} errors`);
    return { processed: totalProcessed, skipped: skippedCount, errors: errorCount };

  } catch (error) {
    console.error(`Error syncing member RSVP for event ${eventId}:`, error);
    throw error;
  }
}

// Sync member attendance responses for a specific event
export async function syncMemberEventAttendance(eventId) {
  try {
    console.log(`Syncing member attendance for event ${eventId}...`);

    const event = await prisma.events.findUnique({
      where: { id: eventId }
    });

    if (!event) {
      throw new Error(`Event not found: ${eventId}`);
    }

    if (!event.memberAttendanceForm) {
      console.warn(`Event ${eventId} has no member attendance form URL. Skipping sync.`);
      return { processed: 0, errors: 0 };
    }

    const formId = extractFormIdFromUrl(event.memberAttendanceForm);
    if (!formId) {
      console.warn(`Invalid member attendance form URL for event ${eventId}: ${event.memberAttendanceForm}`);
      return { processed: 0, errors: 0 };
    }

    console.log(`Fetching responses from member attendance form: ${formId}`);
    const responses = await getResponses(formId);

    const existingResponseIds = new Set(
      (await prisma.memberEventAttendance.findMany({
        where: { responseId: { in: responses.map(r => r.responseId) } },
        select: { responseId: true }
      })).map(r => r.responseId).filter(Boolean)
    );

    const newResponses = responses.filter(response => !existingResponseIds.has(response.responseId));
    console.log(`Found ${newResponses.length} new member attendance responses to process`);

    let successCount = 0;
    let errorCount = 0;
    let totalProcessed = 0;
    let skippedCount = 0;

    for (const response of newResponses) {
      totalProcessed++;

      try {
        const transformedData = transformEventResponse(response, eventId, 'member-attendance');
        let member = null;
        if (transformedData.studentId) {
          member = await prisma.user.findUnique({
            where: { studentId: transformedData.studentId }
          });
        }

        if (!member && transformedData.email) {
          member = await prisma.user.findUnique({
            where: { email: transformedData.email }
          });
        }

        if (!member) {
          console.warn(`Member not found for attendance response ${response.responseId}`);
          errorCount++;
          continue;
        }

        // Already checked in through this form. Taking the second response too
        // would swap the stored id back and forth on every sync.
        const existing = await prisma.memberEventAttendance.findUnique({
          where: { eventId_memberId: { eventId, memberId: member.id } }
        });
        if (existing?.responseId) {
          skippedCount++;
          continue;
        }

        await prisma.memberEventAttendance.upsert({
          where: {
            eventId_memberId: {
              eventId,
              memberId: member.id
            }
          },
          update: {
            responseId: transformedData.responseId,
            source: 'GOOGLE_FORM'
          },
          create: {
            responseId: transformedData.responseId,
            eventId,
            memberId: member.id,
            source: 'GOOGLE_FORM'
          }
        });

        successCount++;
        console.log(`Successfully processed member attendance response ${transformedData.responseId} for member ${member.id}`);
      } catch (error) {
        console.error(`Error processing member attendance response ${response.responseId}:`, error);
        errorCount++;
      }
    }

    console.log(`Member attendance sync completed for event ${eventId}: ${totalProcessed} processed, ${skippedCount} already recorded, ${errorCount} errors`);
    return { processed: totalProcessed, skipped: skippedCount, errors: errorCount };
  } catch (error) {
    console.error(`Error syncing member attendance for event ${eventId}:`, error);
    throw error;
  }
}

// The forms an event can carry: the column with the link, the key its counts are
// reported under, and what reads it.
const EVENT_FORMS = [
  { column: 'rsvpForm', key: 'rsvp', sync: syncEventRSVP },
  { column: 'attendanceForm', key: 'attendance', sync: syncEventAttendance },
  { column: 'memberRsvpUrl', key: 'memberRsvp', sync: syncMemberEventRSVP },
  { column: 'memberAttendanceForm', key: 'memberAttendance', sync: syncMemberEventAttendance }
];

/**
 * Sync every form of every event, or only of events ending after `endedAfter`.
 * Each form is read on its own, so a broken RSVP link does not cost the event
 * its check-ins.
 */
export async function syncAllEventForms({ endedAfter } = {}) {
  try {
    const events = await prisma.events.findMany({
      where: {
        OR: EVENT_FORMS.map(({ column }) => ({ [column]: { not: null } })),
        ...(endedAfter ? { eventEndDate: { gte: endedAfter } } : {})
      }
    });

    console.log(`Syncing forms for ${events.length} event(s)...`);

    const results = [];
    for (const event of events) {
      const eventResult = { eventId: event.id, eventName: event.eventName };
      for (const { column, key, sync } of EVENT_FORMS) {
        eventResult[key] = { processed: 0, errors: 0 };
        if (!event[column]) continue;
        try {
          eventResult[key] = await sync(event.id);
        } catch (error) {
          // Already logged by the sync itself.
          eventResult[key] = { processed: 0, errors: 1, error: error.message };
        }
      }
      results.push(eventResult);
    }
    return results;
  } catch (error) {
    console.error('Error in syncAllEventForms:', error);
    throw error;
  }
}

// How long after an event ends the scheduled sync keeps reading its forms, for
// check-ins filled in late. An admin's Sync still reads an event of any age.
export const EVENT_SYNC_GRACE_MS = 3 * 24 * 60 * 60 * 1000;

let scheduledRunActive = false;

/**
 * The scheduled sync: events still to come, under way or recently over. A run
 * slower than the schedule is skipped over rather than overlapped, and nothing
 * thrown here reaches the cron.
 */
export async function runScheduledEventSync(now = new Date()) {
  if (scheduledRunActive) return null;
  scheduledRunActive = true;
  try {
    return await syncAllEventForms({ endedAfter: new Date(now.getTime() - EVENT_SYNC_GRACE_MS) });
  } catch {
    return null; // logged by syncAllEventForms
  } finally {
    scheduledRunActive = false;
  }
}
