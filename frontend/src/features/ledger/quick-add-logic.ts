/** Rules for the small "add a project or a client right here" forms (quick-add.tsx). */

/** The server's rule for a project code (packages/contracts: createProjectSchema): 2 to 20 letters, digits, - or _. */
export const PROJECT_CODE_RE = /^[A-Za-z0-9_-]{2,20}$/;

/** A short code made from the project's name: "Acme website redesign" becomes "ACME-WEBSITE-REDESIGN" (at most 20 characters). */
export function suggestProjectCode(name: string): string {
  const code = name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 20)
    .replace(/-+$/g, "");
  // The server needs at least 2 characters: a one-letter name suggests nothing and the person types a code.
  return code.length >= 2 ? code : "";
}

/** What is wrong with a project code, in plain words (nothing when it is fine). */
export function projectCodeProblem(code: string): string | undefined {
  if (!code.trim()) return "Give the project a short code";
  if (!PROJECT_CODE_RE.test(code.trim())) return "Use 2 to 20 letters, digits, - or _ (for example ACME-WEB)";
  return undefined;
}

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** What is wrong with the name and email of a quick-add form (nothing when both are fine). The email is optional. */
export function partyProblem(name: string, email: string): string | undefined {
  if (name.trim().length < 2) return "Enter a name (at least 2 letters)";
  if (email.trim() && !EMAIL_RE.test(email.trim())) return "Enter a valid email, or leave it empty";
  return undefined;
}

/** The first digit of an account code in each group (packages/contracts: GROUP_FIRST_DIGIT): assets 1 ... expenses 5. */
export const ACCOUNT_GROUP_DIGIT = { asset: "1", liability: "2", equity: "3", income: "4", expense: "5" } as const;
export type QuickAccountGroup = keyof typeof ACCOUNT_GROUP_DIGIT;

/**
 * The next free 4-digit account code in a group: one above the highest code the group already has (5701 after 5700),
 * skipping codes that are taken. A group with no accounts starts at its first digit and 001 (5001). Empty when the
 * group's 999 codes are all used (the person then types a longer code).
 */
export function suggestAccountCode(existing: Array<{ code: string; group: string }>, group: QuickAccountGroup): string {
  const base = Number(ACCOUNT_GROUP_DIGIT[group]) * 1000;
  const taken = new Set(existing.map((a) => a.code));
  const inGroup = existing.filter((a) => a.group === group && /^\d{4}$/.test(a.code)).map((a) => Number(a.code));
  const start = inGroup.length ? Math.max(...inGroup) + 1 : base + 1;
  for (const from of [start, base + 1]) {
    for (let n = from; n <= base + 999; n++) if (!taken.has(String(n))) return String(n);
  }
  return "";
}

/** What is wrong with a new account's name, group and code, in plain words (nothing when all are fine). Same rules as the server. */
export function accountProblem(code: string, name: string, group: QuickAccountGroup): string | undefined {
  if (name.trim().length < 2) return "Enter a name (at least 2 letters)";
  const c = code.trim();
  if (!/^[1-5]\d{3,5}$/.test(c)) return "A code is 4 to 6 digits starting with 1 to 5";
  if (!c.startsWith(ACCOUNT_GROUP_DIGIT[group])) return `A ${group} account's code starts with ${ACCOUNT_GROUP_DIGIT[group]}`;
  return undefined;
}
