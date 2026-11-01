/** Client-side checks mirror the API's so most mistakes are caught before a round trip. The API stays the authority. */
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

export function isValidEmail(raw: string): boolean {
  const email = raw.trim();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function isValidPassword(password: string): boolean {
  return password.length >= PASSWORD_MIN && password.length <= PASSWORD_MAX && password.trim().length > 0;
}

export const SPACE_NAME_MAX = 80;

export function isValidSpaceName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= SPACE_NAME_MAX;
}
