/** A subscriber's user_id: the ISP's own short ID, unique on one desk, such as amehta1. */

const USER_ID = /^[a-z][a-z0-9._-]{2,31}$/;

export const USER_ID_RULE = "3 to 32 characters: lowercase letters, numbers, and . _ -, starting with a letter. For example amehta1.";

export function normalizeUserId(value: string) {
  return value.trim().toLowerCase();
}

export function isValidUserId(value: string) {
  return USER_ID.test(value);
}

/** First initial plus last name, so Arjun Mehta gives "amehta". */
export function userIdBase(name: string) {
  const words = name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "user";
  const base = words.length === 1 ? words[0] : `${words[0][0]}${words[words.length - 1]}`;
  const trimmed = base.slice(0, 28);
  return trimmed.length >= 2 ? trimmed : `${trimmed}user`.slice(0, 28);
}

/** The base with the lowest number that is not taken: amehta1, amehta2, ... */
export function nextFreeUserId(base: string, taken: Set<string>) {
  for (let n = 1; ; n += 1) {
    const candidate = `${base}${n}`;
    if (!taken.has(candidate)) return candidate;
  }
}
