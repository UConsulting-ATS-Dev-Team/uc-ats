// Mirrors MIN_PASSWORD_LENGTH in server/src/utils/externalTalent.js, which is
// the check that counts. Applies to new passwords only, never to signing in.
export const MIN_PASSWORD_LENGTH = 10;

export const PASSWORD_HINT = `At least ${MIN_PASSWORD_LENGTH} characters.`;

export const PASSWORD_TOO_SHORT = `Password must be at least ${MIN_PASSWORD_LENGTH} characters.`;
