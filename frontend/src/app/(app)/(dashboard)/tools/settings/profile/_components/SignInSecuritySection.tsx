"use client";

import { Loader2, ShieldCheck } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import LoadError from "../../../_components/LoadError";
import { getSignInSecurity, type SignInSecurity } from "@/lib/auth/authClient";

/**
 * Read-only view of what sign-in protection this install enforces
 * (TASK-2544). Every value comes from the server's running configuration.
 */

const SESSION_MODE: Record<SignInSecurity["sessionMode"], string> = {
  off: "Off: no BawtHub sign-in; access is whatever the network or a login proxy allows",
  enroll: "Setting up: passkeys can be added, but requests aren't required to be signed in yet",
  on: "On: every request needs a signed-in session",
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 border-b border-white/10 py-2 last:border-b-0 @md:flex-row @md:gap-4">
      <dt className="shrink-0 text-caption text-white/60 @md:w-44">{label}</dt>
      <dd className="min-w-0 break-words text-body text-white/90">{children}</dd>
    </div>
  );
}

function siteOf(origin: string | null): string {
  if (!origin) return "not recorded";
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

export default function SignInSecuritySection() {
  const report = useQuery({ queryKey: ["auth", "sign-in-security"], queryFn: getSignInSecurity, retry: 1 });

  return (
    <section className="rounded-2xl border border-[var(--border-default)] bg-[var(--surface-2)] p-4 sm:p-5" aria-labelledby="sign-in-security-title">
      <h2 id="sign-in-security-title" className="inline-flex items-center gap-2 text-reading font-semibold text-[var(--text-primary)]">
        <ShieldCheck aria-hidden className="h-4 w-4 text-white/60" /> Sign-in security
      </h2>
      <p className="mt-0.5 text-caption text-[var(--text-secondary)]">What this site enforces right now, as reported by its server.</p>

      {report.isPending ? (
        <p className="mt-4 inline-flex items-center gap-2 text-body text-white/60">
          <Loader2 aria-hidden className="h-4 w-4 animate-spin" /> Loading…
        </p>
      ) : !report.data ? (
        <LoadError className="mt-4" what="Sign-in security" load={report} />
      ) : (
        <dl className="@container mt-3">
          <Row label="Sign-in sessions">{SESSION_MODE[report.data.sessionMode]}</Row>
          <Row label="Login proxy identity">
            {report.data.proxyHeadersTrusted
              ? "Trusted: the login page in front of this site vouches for who you are"
              : "Not trusted: identity sent by a proxy is ignored"}
          </Row>
          {report.data.passkey ? (
            <>
              <Row label="Passkey domain">{report.data.passkey.domain}</Row>
              <Row label="Passkeys work on">{report.data.passkey.origins.map(siteOf).join(", ")}</Row>
            </>
          ) : null}
          <Row label="Password sign-in">{report.data.passwordEnabled ? "On" : "Off (kept only for account recovery)"}</Row>
          <Row label="Single sign-on (OIDC)">
            {report.data.oidcProviders.length ? report.data.oidcProviders.map((p) => p.name).join(", ") : "Off"}
          </Row>
          {report.data.passkeys ? (
            <Row label="Your passkeys">
              {report.data.passkeys.length === 0 ? (
                "None yet"
              ) : (
                <ul className="space-y-1">
                  {report.data.passkeys.map((key) => (
                    <li key={key.id}>
                      {key.name || "Passkey"}
                      <span className="text-white/60">
                        {" · added on "}
                        {siteOf(key.origin)}
                        {key.domain ? ` · works on ${key.domain}` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Row>
          ) : null}
        </dl>
      )}
    </section>
  );
}
