/** `confirm` makes it a question: the form shows a button that saves again with this name and value. */
export type FormProblem = { error: string; field?: string; confirm?: { name: string; value: string; label: string } };

/**
 * Saves report an error by redirecting with ?error=. When that redirect only reloads the page the form is on (`here`),
 * this returns the error so the form can show it and keep its entries. For anything else it returns null, and the
 * redirect carries on: a good save, a sign-in, or an error that belongs on another page.
 */
export function problemOnPage(thrown: unknown, here: string): FormProblem | null {
  const digest = thrown instanceof Error && "digest" in thrown ? String(thrown.digest) : "";
  if (!digest.startsWith("NEXT_REDIRECT;")) return null;
  const target = new URL(digest.split(";").slice(2, -2).join(";"), "http://desk.invalid");
  const error = target.searchParams.get("error");
  return error && target.pathname === here ? { error } : null;
}
