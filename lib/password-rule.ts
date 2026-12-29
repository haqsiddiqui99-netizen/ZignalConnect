/** What a new password needs. Forms and server actions share this. Passwords saved earlier keep working. */

export const MIN_PASSWORD = 8;

export const PASSWORD_RULES = [
  { key: "length", label: `At least ${MIN_PASSWORD} characters`, test: (password: string) => password.length >= MIN_PASSWORD },
  { key: "lower", label: "lower letter", test: (password: string) => /[a-z]/.test(password) },
  { key: "upper", label: "upper letter", test: (password: string) => /[A-Z]/.test(password) },
  { key: "number", label: "number", test: (password: string) => /\d/.test(password) },
  { key: "symbol", label: "special character", test: (password: string) => /[^A-Za-z0-9]/.test(password) },
] as const;

/** "desk" is for owners, staff and the Zignal admin, who can see other people's details. */
export type PasswordFor = "desk" | "subscriber";

export const PASSWORD_HINT: Record<PasswordFor, string> = {
  desk: `Use at least ${MIN_PASSWORD} characters, with a lower letter, an upper letter, a number, and a special character.`,
  subscriber: `Use at least ${MIN_PASSWORD} characters.`,
};

/** The first guesses anyone would try: 11111111, 12345678, Password@123 and the like. */
function easyGuess(password: string) {
  return /^(.)\1*$/.test(password) || "01234567890123456789".includes(password) || /^(password|qwerty|abcd|welcome|admin)[a-z]*[^a-z]*$/i.test(password);
}

/** What is wrong with a new password, or "". */
export function passwordProblem(password: string, who: PasswordFor) {
  const rules = who === "desk" ? PASSWORD_RULES : PASSWORD_RULES.slice(0, 1);
  if (!rules.every((rule) => rule.test(password))) return PASSWORD_HINT[who];
  return easyGuess(password) ? "That password is too easy to guess. Choose another." : "";
}
