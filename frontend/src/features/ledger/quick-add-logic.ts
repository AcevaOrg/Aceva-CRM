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
