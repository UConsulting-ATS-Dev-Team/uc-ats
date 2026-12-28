import fs from 'node:fs';
import path from 'node:path';

// Load event form configurations
function loadEventFormConfig(configType) {
  const configPath = path.resolve(process.cwd(), `event-${configType}-config.json`);
  try {
    return JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch (error) {
    console.warn(`Warning: Could not load event ${configType} config:`, error.message);
    return null;
  }
}

// Event forms (RSVP, attendance and the member versions) have no question-id
// map: `database_mappings` is empty in all four event-*-config.json files, and
// a Google Form response carries question ids, never question titles. So the
// titles come from the form itself, fetched once per sync run
// (`getFormQuestions` in services/google/forms.js, turned into a map by
// `buildQuestionTitleMap`), and each question is matched to a field by its
// title against `field_patterns`.
//
// Without titles there is nothing to match on, so this throws and the sync
// falls back to `createDynamicEventMapping`, which guesses from the answers
// themselves. That guess is what used to run for every event form, and it is
// why first sign-ups got the wrong first and last names: it takes the two
// shortest word-like answers, which on most forms are not the name questions.

// Turn the items of a `forms.get` response into { questionId: title }.
export function buildQuestionTitleMap(items) {
  const titles = {};
  for (const item of items || []) {
    const questionId = item?.questionItem?.question?.questionId;
    if (questionId && typeof item.title === 'string') {
      titles[questionId] = item.title;
    }
  }
  return titles;
}

// Transform event form response using configuration mappings
export function transformEventFormResponse(formResponse, configType, eventId, questionTitles = {}) {
  const config = loadEventFormConfig(configType);
  if (!config) {
    throw new Error(`No configuration found for event form type: ${configType}`);
  }
  if (!questionTitles || Object.keys(questionTitles).length === 0) {
    throw new Error(`No question titles for this ${configType} form, so its answers cannot be matched by title`);
  }

  const dbRecord = {
    responseId: formResponse.responseId,
    eventId: eventId,
    createdAt: new Date(formResponse.createTime),
    rawResponse: formResponse // Keep raw data as backup
  };

  // Pick one question per field: the one whose title matches that field best.
  // Answers arrive in no particular order, so "last one wins" would let a
  // question like "Who referred you? (their name)" overwrite the real name.
  const chosen = {};
  for (const [questionId, answerData] of Object.entries(formResponse.answers || {})) {
    let mapping = null;
    let score = 0;

    if (config.database_mappings && config.database_mappings[questionId]) {
      mapping = config.database_mappings[questionId];
      score = Infinity;
    } else {
      const questionTitle = getQuestionTitle(questionTitles, questionId);
      const match = findMappingByPatterns(config.field_patterns || {}, questionTitle);
      if (match) {
        mapping = match.mapping;
        score = match.score;
      } else {
        console.warn(`No mapping found for question ID: ${questionId} with title: "${questionTitle}"`);
      }
    }

    if (!mapping) continue;
    const current = chosen[mapping.field];
    if (!current || score > current.score) {
      chosen[mapping.field] = { mapping, score, answerData };
    }
  }

  for (const { mapping, answerData } of Object.values(chosen)) {
    const value = extractAnswerValue(answerData);
    const transformedValue = transformEventValue(value, mapping);
    dbRecord[mapping.field] = transformedValue;
  }

  // A form set to collect email addresses puts the address on the response,
  // not in an answer.
  if (!dbRecord.email && formResponse.respondentEmail) {
    dbRecord.email = String(formResponse.respondentEmail).trim();
  }

  // Post-processing: Handle fullName field
  // If fullName exists but firstName/lastName don't, split it
  if (dbRecord.fullName && !dbRecord.firstName && !dbRecord.lastName) {
    const nameParts = dbRecord.fullName.trim().split(/\s+/);
    dbRecord.firstName = nameParts[0] || '';
    dbRecord.lastName = nameParts.slice(1).join(' ') || '';
  }
  delete dbRecord.fullName;

  // Also handle case where firstName contains a full name (spaces) but lastName is missing
  // This can happen if a single "Full Name" question was incorrectly mapped to firstName
  if (dbRecord.firstName && !dbRecord.lastName && dbRecord.firstName.includes(' ')) {
    const nameParts = dbRecord.firstName.trim().split(/\s+/);
    if (nameParts.length >= 2) {
      dbRecord.firstName = nameParts[0];
      dbRecord.lastName = nameParts.slice(1).join(' ');
    }
  }

  // Matching by title found nothing to identify the person by: the form's
  // questions are worded in a way the patterns do not cover. Let the caller
  // fall back to guessing rather than store a nameless, addressless row.
  if (!dbRecord.email && !dbRecord.studentId) {
    throw new Error(`No email or student ID question matched on this ${configType} form`);
  }

  return dbRecord;
}

// Extract question title from the form's own questions
function getQuestionTitle(questionTitles, questionId) {
  return (questionTitles && questionTitles[questionId]) || '';
}

// Lowercase, drop punctuation and collapse spaces, so "First Name:" and
// "first name" compare equal.
function normalizeTitle(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9&]+/g, ' ')
    .trim();
}

// Find mapping by field patterns.
//
// A pattern matches when it appears in the title as whole words, so "id" does
// not match "did you attend" and "name" does not match "username". Among the
// fields that match, the most specific wins: a title that is exactly the
// pattern beats one that only contains it, and a longer pattern beats a
// shorter one. That is what sends "First Name" to firstName rather than to
// fullName's generic "name".
//
// A one-word pattern ("name", "first", "email") only counts in a short title
// of up to SHORT_TITLE_WORDS words. Otherwise "Is this your first UC event?"
// would fill in a first name and "Who referred you? (their name)" a full name.
//
// Returns { mapping, score } or null.
const SHORT_TITLE_WORDS = 4;

function findMappingByPatterns(fieldPatterns, questionTitle) {
  const title = normalizeTitle(questionTitle);
  if (!title) return null;
  const padded = ` ${title} `;
  const titleWords = title.split(' ').length;

  let best = null;
  for (const fieldConfig of Object.values(fieldPatterns)) {
    for (const rawPattern of fieldConfig.patterns || []) {
      const pattern = normalizeTitle(rawPattern);
      if (!pattern || !padded.includes(` ${pattern} `)) continue;
      if (!pattern.includes(' ') && titleWords > SHORT_TITLE_WORDS) continue;
      const score = (title === pattern ? 1000 : 0) + pattern.length;
      if (!best || score > best.score) {
        best = { mapping: fieldConfig, score };
      }
    }
  }
  return best;
}

// Extract the actual answer value from Google Form response structure
function extractAnswerValue(answerData) {
  if (answerData.textAnswers?.answers?.[0]?.value) {
    return answerData.textAnswers.answers[0].value;
  }
  if (answerData.fileUploadAnswers?.answers?.[0]) {
    return answerData.fileUploadAnswers.answers[0];
  }
  return null;
}

// Transform a value based on its mapping configuration
function transformEventValue(value, mapping) {
  if (value === null || value === undefined) {
    return mapping.required ? null : undefined;
  }

  switch (mapping.type) {
    case 'boolean':
      if (mapping.transform) {
        return mapping.transform[value] ?? null;
      }
      return Boolean(value);
    
    case 'decimal':
      const numValue = parseFloat(value);
      return isNaN(numValue) ? null : numValue;
    
    case 'string':
      let stringValue = String(value).trim();
      
      // Apply regex transformation if specified
      if (mapping.transform_regex && mapping.transform_replace !== undefined) {
        const regex = new RegExp(mapping.transform_regex, 'g');
        stringValue = stringValue.replace(regex, mapping.transform_replace);
      }
      
      return stringValue;
    
    default:
      return value;
  }
}

// Create a more flexible mapping function that tries to match form fields dynamically
export function createDynamicEventMapping(formResponse, eventId, configType) {
  const answers = formResponse.answers || {};
  const mappedData = {
    responseId: formResponse.responseId,
    eventId: eventId,
    createdAt: new Date(formResponse.createTime),
    rawResponse: formResponse
  };

  console.log(`Dynamic mapping for ${configType} - Raw answers:`, JSON.stringify(answers, null, 2));

  // First, check for respondentEmail at the top level (Google Forms provides this)
  if (formResponse.respondentEmail && !mappedData.email) {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (emailRegex.test(formResponse.respondentEmail)) {
      mappedData.email = formResponse.respondentEmail;
      console.log(`Found email from respondentEmail: ${formResponse.respondentEmail}`);
    }
  }

  // Try to extract common fields by analyzing answer values
  const nameValues = [];
  
  Object.entries(answers).forEach(([questionId, answerData]) => {
    const value = extractAnswerValue(answerData);
    if (!value) return;

    const stringValue = String(value).trim();
    console.log(`Processing question ${questionId}: "${stringValue}"`);
    
    // Email detection - more comprehensive (only if not already found)
    if (!mappedData.email && stringValue.includes('@') && stringValue.includes('.')) {
      // Basic email validation
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (emailRegex.test(stringValue)) {
        mappedData.email = stringValue;
        console.log(`Found email from answer: ${stringValue}`);
      }
    }
    
    // Student ID detection (9 digits)
    if (/^\d{9}$/.test(stringValue) && !mappedData.studentId) {
      mappedData.studentId = stringValue;
      console.log(`Found student ID: ${stringValue}`);
    }
    
    // Collect potential name values for later processing
    if (/^[a-zA-Z\s\-']+$/.test(stringValue) && stringValue.length < 50 && stringValue.length > 1) {
      nameValues.push(stringValue);
    }
  });

  // Process collected name values to find first and last names
  if (nameValues.length > 0) {
    // First, check if any name value contains spaces (likely a full name field)
    const fullNameValue = nameValues.find(name => name.includes(' ') && name.trim().split(/\s+/).length >= 2);
    
    if (fullNameValue) {
      // If we found a full name, split it first
      const nameParts = fullNameValue.trim().split(/\s+/);
      if (nameParts.length >= 2) {
        mappedData.firstName = nameParts[0];
        mappedData.lastName = nameParts.slice(1).join(' ');
        console.log(`Split full name "${fullNameValue}" into firstName: "${mappedData.firstName}", lastName: "${mappedData.lastName}"`);
      }
    } else {
      // No full name found - we likely have separate first and last name fields
      // Sort name values by length (shorter names are more likely to be first names)
      const sortedNames = nameValues.sort((a, b) => a.length - b.length);
      
      // Assign first name (shortest name that looks like a first name)
      if (!mappedData.firstName && sortedNames.length > 0) {
        mappedData.firstName = sortedNames[0];
        console.log(`Found first name: ${sortedNames[0]}`);
      }
      
      // Assign last name (second shortest name if multiple names exist)
      if (!mappedData.lastName && sortedNames.length > 1) {
        mappedData.lastName = sortedNames[1];
        console.log(`Found last name: ${sortedNames[1]}`);
      } else if (!mappedData.lastName && sortedNames.length === 1) {
        // Only one name value and it doesn't contain spaces
        // Use it as first name and set last name to empty
        mappedData.lastName = '';
        console.log(`Only one single-word name found, setting last name to empty`);
      }
    }
  }

  console.log(`Final mapped data:`, JSON.stringify(mappedData, null, 2));
  return mappedData;
}

// Get supported event form types
export function getSupportedEventFormTypes() {
  return ['attendance', 'rsvp', 'member-rsvp', 'member-attendance'];
}

// Validate event form configuration
export function validateEventFormConfig(configType) {
  const config = loadEventFormConfig(configType);
  if (!config) {
    return { valid: false, error: `Configuration file not found for ${configType}` };
  }

  if (!config.database_mappings) {
    return { valid: false, error: 'database_mappings not found in configuration' };
  }

  // Check for required fields
  const mappings = config.database_mappings;
  const hasEmail = Object.values(mappings).some(m => m.field === 'email');
  const hasStudentId = Object.values(mappings).some(m => m.field === 'studentId');

  if (!hasEmail || !hasStudentId) {
    return { 
      valid: false, 
      error: 'Configuration must include mappings for email and studentId fields' 
    };
  }

  return { valid: true };
}