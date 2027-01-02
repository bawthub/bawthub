import { useState, type ReactNode } from "react";
import { findNavigationDestination } from "@/lib/navigation/catalog";
import type { InstallFeature } from "@/lib/installCapabilities";
import { usePathname } from "@/lib/routing";
import { useInstallFeature } from "./installCapabilitiesQuery";
import { useVoiceCapability, VoiceOffNote } from "./VoiceCapability";

const box = "rounded-xl border border-white/10 bg-black/25 p-5";

/**
 * Shows a page only once this install is known to have the feature its catalog
 * entry `requires` (or the check failed, so the page reports the real problem).
 * Menus and search already leave such a page out; this answers its address.
 */
export default function InstallFeatureGate({ children }: { children: ReactNode }) {
  const page = findNavigationDestination(usePathname());
  if (!page?.requires) return children;
  return <FeaturePage key={page.key} feature={page.requires} title={page.title}>{children}</FeaturePage>;
}

function FeaturePage({ feature, title, children }: { feature: InstallFeature; title: string; children: ReactNode }) {
  const installed = useInstallFeature(feature);
  // Voice has its own provider: direct local voice development has no proxy to ask.
  const voice = useVoiceCapability();
  const state = feature === "voice" ? voice : installed;
  const [connecting, setConnecting] = useState(false);

  if (state === "checking") return <div className={`${box} text-body text-white/70`}>Loading…</div>;
  if (state !== "off" || connecting) return children;
  return (
    <div className="flex flex-col gap-4 pb-6">
      <h1 className="text-title font-semibold text-white">{title}</h1>
      {feature === "voice" ? <VoiceOffNote className={box} /> : null}
      {feature === "ops" ? (
        <p className={`${box} text-body text-white/70`}>
          This install runs without the service runner, so there are no services to show. To turn it on, set
          TENANT_OPS=1 in its tenant.env file and run the BawtHub installer again.
        </p>
      ) : null}
      {feature === "bugReports" ? (
        <p className={`${box} text-body text-white/70`}>
          No report service is connected to this install. Only the team that collects bug reports about BawtHub needs this page.
        </p>
      ) : null}
      {feature === "nameService" ? (
        <div className={`${box} flex flex-col items-start gap-3 text-body text-white/70`}>
          <p>No name service is connected to this install. Only someone who runs a service that gives other installs their address needs this page.</p>
          <button type="button" onClick={() => setConnecting(true)}
            className="inline-flex min-h-11 items-center rounded-lg border btn-raised px-3 text-body">
            Connect a name service
          </button>
        </div>
      ) : null}
    </div>
  );
}
