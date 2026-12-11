/**
 * TASK-3022: the original authorize request, minus the login redirect's
 * signature. The caller has just authenticated the user, so a `login`
 * prompt is satisfied and dropped; otherwise authorize would send the
 * browser straight back to /login.
 */
export function authorizeResumeUrl(search: string): string {
  const params = new URLSearchParams(search);
  params.delete("sig");
  params.delete("exp");
  const prompt = (params.get("prompt") ?? "").split(" ").filter((p) => p && p !== "login");
  if (prompt.length) params.set("prompt", prompt.join(" "));
  else params.delete("prompt");
  return `/api/auth/oauth2/authorize?${params}`;
}

/** The client asked for fresh authentication, so an existing session doesn't count. */
export function wantsFreshLogin(search: string): boolean {
  return (new URLSearchParams(search).get("prompt") ?? "").split(" ").includes("login");
}
