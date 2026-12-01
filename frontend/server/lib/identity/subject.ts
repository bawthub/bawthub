/**
 * Unauthenticated-request policy (TASK-1029 actor/subject contract).
 *
 * The actor is who the request proves it is (a trusted identity proxy). An
 * authenticated actor always acts as itself. Unauthenticated requests follow
 * a configurable policy:
 *   BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY=selected-subject
 *     honor the client's selected subject (`X-BawtHub-Subject`, else the
 *     picker cookie) — for deployments with no identity proxy
 *     (LAN dev, single-user installs)
 *   BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY=anonymous
 *     no user is set; per-user data shares the `_anonymous` bucket
 * Default: `anonymous` in production, `selected-subject` elsewhere. Unknown
 * values fail closed to `anonymous`.
 *
 * userGuard applies this policy and sets the one request user
 * (requestUser.ts); nothing else reads the subject header or cookie.
 */

export const ANONYMOUS_ENTITY = "_anonymous";
export const SUBJECT_HEADER = "x-bawthub-subject";

export type UnauthenticatedSubjectPolicy = "selected-subject" | "anonymous";

export function unauthenticatedSubjectPolicy(
  env: NodeJS.ProcessEnv = process.env,
): UnauthenticatedSubjectPolicy {
  const raw = env.BAWTHUB_UNAUTHENTICATED_SUBJECT_POLICY?.trim();
  if (!raw) return env.NODE_ENV === "production" ? "anonymous" : "selected-subject";
  return raw === "selected-subject" ? "selected-subject" : "anonymous";
}
