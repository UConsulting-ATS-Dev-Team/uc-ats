import fs from 'node:fs';
import path from 'node:path';
import { respondentName } from './eventFormNames.js';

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

// Transform event form response using configuration mappings
export function transformEventFormResponse(formResponse, configType, eventId) {
  const config = loadEventFormConfig(configType);
  if (!config) {
    throw new Error(`No configuration found for event form type: ${configType}`);
  }

  const dbRecord = {
    responseId: formResponse.responseId,
    eventId: eventId,
    createdAt: new Date(formResponse.createTime),
    rawResponse: formResponse // Keep raw data as backup
  };

  // Transform each answer using the field mappings
  for (const [questionId, answerData] of Object.entries(formResponse.answers || {})) {
    let mapping = null;

    // First try direct questionId mapping (like your existing form-config.json)
    if (config.database_mappings && config.database_mappings[questionId]) {
      mapping = config.database_mappings[questionId];
    } else {
      // Try to match by field patterns (for forms without explicit question IDs)
      const questionTitle = getQuestionTitle(formResponse, questionId);
      mapping = findMappingByPatterns(config.field_patterns || {}, questionTitle);
    }

    if (!mapping) {
      console.warn(`No mapping found for question ID: ${questionId} with title: "${questionTitle}"`);
      continue;
    }

    const value = extractAnswerValue(answerData);
    const transformedValue = transformEventValue(value, mapping);

    dbRecord[mapping.field] = transformedValue;
  }

  // Post-processing: Handle fullName field
  // If fullName exists but firstName/lastName don't, split it
  if (dbRecord.fullName && !dbRecord.firstName && !dbRecord.lastName) {
    const nameParts = dbRecord.fullName.trim().split(/\s+/);
    dbRecord.firstName = nameParts[0] || '';
    dbRecord.lastName = nameParts.slice(1).join(' ') || '';
    console.log(`Split fullName "${dbRecord.fullName}" into firstName: "${dbRecord.firstName}", lastName: "${dbRecord.lastName}"`);
    delete dbRecord.fullName; // Remove fullName since we've split it
  }
  
  // Also handle case where firstName contains a full name (spaces) but lastName is missing
  // This can happen if a single "Full Name" question was incorrectly mapped to firstName
  if (dbRecord.firstName && !dbRecord.lastName && dbRecord.firstName.includes(' ')) {
    const nameParts = dbRecord.firstName.trim().split(/\s+/);
    if (nameParts.length >= 2) {
      const originalFirstName = dbRecord.firstName;
      dbRecord.firstName = nameParts[0];
      dbRecord.lastName = nameParts.slice(1).join(' ');
      console.log(`Split firstName "${originalFirstName}" (which contained full name) into firstName: "${dbRecord.firstName}", lastName: "${dbRecord.lastName}"`);
    }
  }
  
  // If firstName/lastName exist but fullName doesn't, that's fine - no action needed
  // If neither firstName nor lastName exist, fall back to dynamic mapping later

  return dbRecord;
}

// Extract question title from form response
function getQuestionTitle(formResponse, questionId) {
  // In a real implementation, this would require the form structure
  // For now, return empty string and rely on question ID mapping
  return '';
}

// Find mapping by field patterns
function findMappingByPatterns(fieldPatterns, questionTitle) {
  if (!questionTitle) return null;
  
  const title = questionTitle.toLowerCase().trim();
  console.log(`Question Title for pattern matching: "${title}"`);
  console.log('Available field patterns:', JSON.stringify(fieldPatterns, null, 2));
  
  // Check each field pattern configuration
  for (const [fieldKey, fieldConfig] of Object.entries(fieldPatterns)) {
    if (fieldConfig.patterns) {
      for (const pattern of fieldConfig.patterns) {
        if (title.includes(pattern.toLowerCase())) {
          return fieldConfig;
        }
      }
    }
  }
  
  return null;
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

// The UID and email are recognised by what the answer looks like; the name only
// by the question's title, so without `questions` (formQuestions) there is none.
export function createDynamicEventMapping(formResponse, eventId, configType, questions = []) {
  const answers = formResponse.answers || {};
  const mappedData = {
    responseId: formResponse.responseId,
    eventId: eventId,
    createdAt: new Date(formResponse.createTime),
    rawResponse: formResponse
  };


  // First, check for respondentEmail at the top level (Google Forms provides this)
  if (formResponse.respondentEmail && !mappedData.email) {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (emailRegex.test(formResponse.respondentEmail)) {
      mappedData.email = formResponse.respondentEmail;
    }
  }

  // Try to extract common fields by analyzing answer values
  Object.values(answers).forEach((answerData) => {
    const value = extractAnswerValue(answerData);
    if (!value) return;

    const stringValue = String(value).trim();
    
    // Email detection - more comprehensive (only if not already found)
    if (!mappedData.email && stringValue.includes('@') && stringValue.includes('.')) {
      // Basic email validation
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (emailRegex.test(stringValue)) {
        mappedData.email = stringValue;
      }
    }
    
    // Student ID detection: 9 digits, however they were spaced.
    // "405 123 456" and "405-123-456" are the same UID.
    const digits = stringValue.replace(/[\s-]/g, '');
    if (/^\d{9}$/.test(digits) && !mappedData.studentId) {
      mappedData.studentId = digits;
    }
  });

  Object.assign(mappedData, respondentName(questions, (id) => answers[id] ? extractAnswerValue(answers[id]) : null));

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