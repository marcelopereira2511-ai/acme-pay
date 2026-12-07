/** The shortest password the dashboard accepts. */
export const PASSWORD_MIN_LENGTH = 12;

/**
 * The longest the identity provider keeps: it hashes with bcrypt, which reads
 * the first 72 bytes and ignores the rest. A longer one would be accepted and
 * then only partly checked, so it is refused instead.
 */
export const PASSWORD_MAX_BYTES = 72;

const encoder = new TextEncoder();

/**
 * What is wrong with a new password and its confirmation, in words for the
 * person, or undefined when it is fine. The length comes first: a short
 * password is the thing to fix, whatever the second entry says.
 */
export function passwordProblem(password: string, confirmation: string): string | undefined {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  }
  if (encoder.encode(password).length > PASSWORD_MAX_BYTES) {
    return `That password is too long. Keep it under ${PASSWORD_MAX_BYTES} bytes, which is about ${PASSWORD_MAX_BYTES} letters and fewer with accents or symbols.`;
  }
  if (password !== confirmation) {
    return "The two passwords do not match.";
  }
  return undefined;
}
