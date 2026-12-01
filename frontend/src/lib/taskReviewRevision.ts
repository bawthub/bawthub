// TASK-1860: review FIXED evidence is either a source commit or an immutable
// ops catalog revision reference. This is format validation, not a lookup or
// attestation that the referenced artifact exists.
export type FixedRevision =
  | { kind: "git"; value: string; abbreviated: string }
  | { kind: "ops-catalog"; value: string; slug: string; version: number; digest: string };

type RevisionDefinition = { regex: RegExp; normalize: (match: RegExpMatchArray) => FixedRevision | null };

const definitions: Record<FixedRevision["kind"], RevisionDefinition> = {
  git: {
    regex: /^[0-9a-f]{7,64}$/i,
    normalize: (match) => {
      const value = match[0].toLowerCase();
      return { kind: "git", value, abbreviated: value.slice(0, 7) };
    },
  },
  "ops-catalog": {
    // The slug grammar is the ops store's case-sensitive grammar. Keep slug
    // case and lower only the digest; version is a positive safe integer.
    regex: /^ops-catalog:([A-Za-z0-9][A-Za-z0-9._-]{0,127})@v([1-9][0-9]*)#sha256:([0-9a-fA-F]{64})$/,
    normalize: (match) => {
      const version = Number(match[2]);
      if (!Number.isSafeInteger(version) || version < 1) return null;
      const slug = match[1];
      const digest = match[3].toLowerCase();
      return { kind: "ops-catalog", value: `ops-catalog:${slug}@v${version}#sha256:${digest}`, slug, version, digest };
    },
  },
};

/** Reject unknown kinds; legacy bare hex is the sole untagged form. */
export function parseFixedRevision(value: unknown): FixedRevision | null {
  if (typeof value !== "string" || value.length > 240) return null;
  const kind = value.includes(":") ? value.slice(0, value.indexOf(":")) : "git";
  if (!Object.hasOwn(definitions, kind)) return null;
  const definition = definitions[kind as FixedRevision["kind"]];
  const match = value.match(definition.regex);
  return match ? definition.normalize(match) : null;
}
