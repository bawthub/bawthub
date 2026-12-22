/** What to tell someone whose passkey sign-in failed. */
export function passkeySignInProblem(error: { code?: string; message?: string }): string {
  // The password manager offered a passkey this server has no record of,
  // usually one that was removed or replaced on another device.
  if (error.code === "PASSKEY_NOT_FOUND") {
    return "That passkey isn't registered here. It may have been removed or replaced. Sync your password manager and try again, or choose another passkey.";
  }
  return error.message || "Passkey sign-in failed";
}
