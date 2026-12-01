import {
  PROXY_IDENTITY_KEY,
  REQUEST_USER_KEY,
  SIGN_IN_STATUS_KEY,
  type ProxyIdentity,
  type RequestUserInfo,
  type SignInStatus,
} from "./identity/requestUser";

/**
 * Shared Hono environment type (TASK-1467 slice 1: one request user).
 *
 * The request user is the only identity value route code may use, and only through
 * lib/identity/requestUser (`requestUser`, `boundUser`, `verifiedUser`).
 * The proxy identity is authMiddleware's raw output; only the identity layer
 * reads it. identitySeam.test.ts enforces both.
 */
export type AppEnv = {
  Variables: {
    /** Forwarded request metadata is trusted only after a socket-peer check. */
    trustedForwardedHeaders?: boolean;
    /** Whose request this is — set once per request by userGuard. */
    [REQUEST_USER_KEY]?: RequestUserInfo;
    /** What the trusted identity proxy said, before userGuard decides. */
    [PROXY_IDENTITY_KEY]?: ProxyIdentity;
    /** BawtHub sign-in outcome, set by userGuard only with sessions on. */
    [SIGN_IN_STATUS_KEY]?: SignInStatus;
  };
};
