/**
 * A readable default name for a new passkey (TASK-2544): who holds it (the
 * password manager, from its AAGUID) or else the device it was made on (from
 * the user agent), plus the site. "Bitwarden, app.example.com". The owner can
 * rename it from its row in Settings.
 */

/** Well-known provider AAGUIDs (community passkey-authenticator-aaguids list). */
const PROVIDERS: Record<string, string> = {
  "ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4": "Google Password Manager",
  "adce0002-35bc-c60a-648b-0b25f1f05503": "Chrome on Mac",
  "fbfc3007-154e-4ecc-8c0b-6e020557d7bd": "iCloud Keychain",
  "dd4ec289-e01d-41c9-bb89-70fa845d4bf2": "iCloud Keychain",
  "08987058-cadc-4b81-b6e1-30de50dcbe96": "Windows Hello",
  "9ddd1817-af5a-4672-a2b9-3e3dd95000a9": "Windows Hello",
  "6028b017-b1d4-4c02-b4b3-afcdafc96bb2": "Windows Hello",
  "d548826e-79b4-db40-a3d8-11116f7e8349": "Bitwarden",
  "bada5566-a7aa-401f-bd96-45619a55120d": "1Password",
  "53414d53-554e-4700-0000-000000000000": "Samsung Pass",
  "531126d6-e717-415c-9320-3d9aa6981239": "Dashlane",
  "0ea242b4-43c4-4a1b-8b17-dd6d0b6baec6": "Keeper",
  "fdb141b2-5d84-443e-8a35-4698c205a502": "KeePassXC",
  "b84e4048-15dc-4dd0-8640-f4f60813c8af": "NordPass",
};

function deviceOf(userAgent: string): string | null {
  if (/Android/.test(userAgent)) return /; wv\)/.test(userAgent) ? "Android app" : "Android";
  if (/iPhone/.test(userAgent)) return "iPhone";
  if (/iPad/.test(userAgent)) return "iPad";
  if (/CrOS/.test(userAgent)) return "Chromebook";
  if (/Mac OS X|Macintosh/.test(userAgent)) return "Mac";
  if (/Windows/.test(userAgent)) return "Windows";
  if (/Linux/.test(userAgent)) return "Linux";
  return null;
}

export function passkeyDefaultName(aaguid: string | null | undefined, userAgent: string | null | undefined, origin: string): string {
  const provider = aaguid ? PROVIDERS[aaguid.toLowerCase()] : undefined;
  const holder = provider ?? deviceOf(userAgent ?? "") ?? "Passkey";
  let host = "";
  try {
    host = new URL(origin).hostname;
  } catch {
    // No usable origin: the holder alone.
  }
  return host ? `${holder}, ${host}` : holder;
}
