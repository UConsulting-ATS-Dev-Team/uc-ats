import prisma from '../prismaClient.js'; 
import { getResponses, getFormQuestions } from './google/forms.js'
import { extractFormIdFromUrl } from '../utils/formUtils.js'
import { transformEventFormResponse, createDynamicEventMapping, buildQuestionTitleMap } from '../utils/eventDataMapper.js'
import { sendRSVPConfirmation, sendAttendanceConfirmation, formatEventDate } from './emailNotifications.js'
import { sendSignupConfirmations } from './eventEmailSettings.js'

// Whether this sync sends confirmation emails is a switch, not a constant:
// `sendSignupConfirmations()` (services/eventEmailSettings.js), which an admin
// flips on the Events page and which is **off by default**.
//
// It is off because sign-ups happen on Luma now, and Luma sends its own
// confirmation and calendar invite the moment somebody registers - an ATS email
// on top of that is a second message about the same sign-up, arriving up to five
// minutes later. It is a switch rather than a deletion because this Google Forms
// path is still here (plan Phase 4 retires it), and a move back should be one
// toggle rather than a revert.
//
// The setting is read once per sync run rather than per response, so a whole
// run agrees with itself about whether it is sending.
//
// The member in-app RSVP confirmation (PUT /api/member/events/:eventId/rsvp) is
// not covered by this switch and still sends: a member who RSVPs in the app
// never touched Luma, so nobody else has written to them.

// The form's question titles, { questionId: title }, read once per sync run so
// answers can be matched to fields by what each question asks. A form the
// service account cannot read, or any other failure here, gives an empty map,
// and every response then falls back to the dynamic guess - the same result
// the sync gave before titles were read at all, so this never stops a sync.
async function getQuestionTitles(formId) {
  try {
    return buildQuestionTitleMap(await getFormQuestions(formId));
  } catch (error) {
    console.warn(`Could not read question titles for form ${formId}, matching answers by guess instead:`, error.message);
    return {};
  }
}

// Transform event form responses using configuration-based mapping
function transformEventResponse(response, eventId, formType, questionTitles) {
  try {
    // Match answers to fields by question title first
    return transformEventFormResponse(response, formType, eventId, questionTitles);
  } catch (configError) {
    console.warn(`Configuration-based transformation failed for ${formType}, falling back to dynamic mapping:`, configError.message);
    
    // Fallback to dynamic mapping if config is missing or incomplete
    return createDynamicEventMapping(response, eventId, formType);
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
    const questionTitles = await getQuestionTitles(formId);

    // Get existing attendance response IDs for this event
    const existingResponseIds = new Set(
      (await prisma.eventAttendance.findMany({
        where: { eventId },
        select: { responseId: true }
      })).map(r => r.responseId)
    );

    // Filter out responses that are already processed
    const newResponses = responses.filter(response => !existingResponseIds.has(response.responseId));
    console.log(`Found ${newResponses.length} new attendance responses to process`);

    let successCount = 0;
    let errorCount = 0;
    let totalProcessed = 0;
    let skippedCount = 0;

    for (const response of newResponses) {
      totalProcessed++; // Count every response we attempt to process
      try {
        const transformedData = transformEventResponse(response, eventId, 'attendance', questionTitles);
        
        // Find or create the candidate
        let candidate = null;
        if (transformedData.studentId) {
          candidate = await prisma.candidate.findUnique({
            where: { studentId: transformedData.studentId }
          });
        }
        
        if (!candidate && transformedData.email) {
          candidate = await prisma.candidate.findUnique({
            where: { email: transformedData.email }
          });
        }

        // Auto-create candidate if not found
        if (!candidate) {
          if (!transformedData.firstName || !transformedData.email) {
            console.warn(`Missing required candidate information for attendance response: ${JSON.stringify({
              studentId: transformedData.studentId,
              email: transformedData.email,
              firstName: transformedData.firstName,
              lastName: transformedData.lastName
            })}`);
            errorCount++;
            continue;
          }

          console.log(`Creating new candidate for attendance response: ${transformedData.firstName} ${transformedData.lastName || '[no last name]'}`);
          
          candidate = await prisma.candidate.create({
            data: {
              firstName: transformedData.firstName,
              lastName: transformedData.lastName || '',
              email: transformedData.email,
              studentId: transformedData.studentId
            }
          });
        }

        // One attendance row per candidate per event. A second form response,
        // or a Luma check-in that got there first, already counts.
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
    const questionTitles = await getQuestionTitles(formId);

    // Get existing RSVP response IDs for this event
    const existingResponseIds = new Set(
      (await prisma.eventRsvp.findMany({
        where: { eventId },
        select: { responseId: true }
      })).map(r => r.responseId)
    );

    // Filter out responses that are already processed
    const newResponses = responses.filter(response => !existingResponseIds.has(response.responseId));
    console.log(`Found ${newResponses.length} new RSVP responses to process`);

    let successCount = 0;
    let errorCount = 0;
    let totalProcessed = 0;
    let skippedCount = 0;

    for (const response of newResponses) {
      totalProcessed++; // Count every response we attempt to process
      try {
        const transformedData = transformEventResponse(response, eventId, 'rsvp', questionTitles);
        
        console.log(`Transformed data for RSVP response:`, JSON.stringify(transformedData, null, 2));
        
        // Find or create the candidate
        let candidate = null;
        if (transformedData.studentId) {
          candidate = await prisma.candidate.findUnique({
            where: { studentId: transformedData.studentId }
          });
        }
        
        if (!candidate && transformedData.email) {
          candidate = await prisma.candidate.findUnique({
            where: { email: transformedData.email }
          });
        }

        // Auto-create candidate if not found
        if (!candidate) {
          if (!transformedData.firstName || !transformedData.email) {
            console.warn(`Missing required candidate information for RSVP response: ${JSON.stringify({
              studentId: transformedData.studentId,
              email: transformedData.email,
              firstName: transformedData.firstName,
              lastName: transformedData.lastName
            })}`);
            errorCount++;
            continue;
          }

          console.log(`Creating new candidate for RSVP response: ${transformedData.firstName} ${transformedData.lastName || '[no last name]'}`);
          
          candidate = await prisma.candidate.create({
            data: {
              firstName: transformedData.firstName,
              lastName: transformedData.lastName || '',
              email: transformedData.email,
              studentId: transformedData.studentId
            }
          });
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
    const questionTitles = await getQuestionTitles(formId);

    // Get existing member RSVP response IDs for this event
    const existingResponseIds = new Set(
      (await prisma.memberEventRsvp.findMany({
        where: { eventId },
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
        const transformedData = transformEventResponse(response, eventId, 'member-rsvp', questionTitles);
        
        console.log(`Transformed data for member RSVP response:`, JSON.stringify(transformedData, null, 2));
        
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
          console.warn(`Member not found for RSVP response: studentId=${transformedData.studentId}, email=${transformedData.email}`);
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

        // No confirmation email goes out from this form path, for the reason at
        // the top of this file: whoever ran the sign-up already sent one. A
        // member who RSVPs in the app (PUT /api/member/events/:eventId/rsvp)
        // still gets one, with the calendar invite - nothing else sends them
        // anything, so that one is not a duplicate of Luma's.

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
    const questionTitles = await getQuestionTitles(formId);

    const existingResponseIds = new Set(
      (await prisma.memberEventAttendance.findMany({
        where: { eventId },
        select: { responseId: true }
      })).map(r => r.responseId).filter(Boolean)
    );

    const newResponses = responses.filter(response => !existingResponseIds.has(response.responseId));
    console.log(`Found ${newResponses.length} new member attendance responses to process`);

    let successCount = 0;
    let errorCount = 0;
    let totalProcessed = 0;

    for (const response of newResponses) {
      totalProcessed++;

      try {
        const transformedData = transformEventResponse(response, eventId, 'member-attendance', questionTitles);
        console.log(`Transformed data for member attendance response:`, JSON.stringify(transformedData, null, 2));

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
          console.warn(`Member not found for attendance response: studentId=${transformedData.studentId}, email=${transformedData.email}`);
          errorCount++;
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

    console.log(`Member attendance sync completed for event ${eventId}: ${totalProcessed} processed, ${errorCount} errors`);
    return { processed: totalProcessed, errors: errorCount };
  } catch (error) {
    console.error(`Error syncing member attendance for event ${eventId}:`, error);
    throw error;
  }
}

// Sync all event forms (both RSVP and attendance) for all active events
export async function syncAllEventForms() {
  try {
    console.log('Starting sync for all event forms...');
    
    // Get all events that have form URLs
    const events = await prisma.events.findMany({
      where: {
        OR: [
          { rsvpForm: { not: null } },
          { attendanceForm: { not: null } },
          { memberRsvpUrl: { not: null } },
          { memberAttendanceForm: { not: null } }
        ]
      }
    });

    console.log(`Found ${events.length} events with forms to sync`);

    const results = [];
    
    for (const event of events) {
      try {
        const eventResult = {
          eventId: event.id,
          eventName: event.eventName,
          rsvp: { processed: 0, errors: 0 },
          attendance: { processed: 0, errors: 0 },
          memberRsvp: { processed: 0, errors: 0 },
          memberAttendance: { processed: 0, errors: 0 }
        };

        // Sync RSVP if form URL exists
        if (event.rsvpForm) {
          eventResult.rsvp = await syncEventRSVP(event.id);
        }

        // Sync attendance if form URL exists  
        if (event.attendanceForm) {
          eventResult.attendance = await syncEventAttendance(event.id);
        }

        // Sync member RSVP if form URL exists
        if (event.memberRsvpUrl) {
          eventResult.memberRsvp = await syncMemberEventRSVP(event.id);
        }

        // Sync member attendance if form URL exists
        if (event.memberAttendanceForm) {
          eventResult.memberAttendance = await syncMemberEventAttendance(event.id);
        }

        results.push(eventResult);
      } catch (error) {
        console.error(`Error syncing event ${event.id}:`, error);
        results.push({
          eventId: event.id,
          eventName: event.eventName,
          error: error.message
        });
      }
    }

    console.log('Event form sync complete:', results);
    return results;
    
  } catch (error) {
    console.error('Error in syncAllEventForms:', error);
    throw error;
  }
}