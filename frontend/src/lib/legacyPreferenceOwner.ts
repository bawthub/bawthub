/** Old browser preferences were not account-scoped. Only the first account
 * resolved by the server on this browser origin may claim them. This marker
 * stores attribution, never a second durable copy of preference values. */
export const LEGACY_PREFERENCE_OWNER_KEY = "bawthub-legacy-preference-owner-v1";

export function legacyPreferenceOwner(): string | null {
  try { return localStorage.getItem(LEGACY_PREFERENCE_OWNER_KEY); } catch { return null; }
}

export function claimLegacyPreferenceOwner(owner: string | null): string | null {
  if (!owner || owner === "_anonymous") return null;
  try {
    const existing = legacyPreferenceOwner();
    if (existing) return existing;
    localStorage.setItem(LEGACY_PREFERENCE_OWNER_KEY, owner);
    return owner;
  } catch {
    // Storage unavailable: do not guess who owns unscoped data.
    return null;
  }
}
