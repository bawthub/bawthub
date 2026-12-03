import { ExternalLink } from "lucide-react";
import Link from "@/lib/AppLink";
import type { ProviderCheckDetail } from "@/lib/systemHealth";
import { providerSettingsPath, type ProviderDescriptor } from "@/app/providers/useProviders";

/** A credential that needs replacing: expiring, expired or rejected. Server
 *  URL providers (TASK-2104) are never described as a credential. */
export function needsCredentialGuide(provider: ProviderCheckDetail | null | undefined): provider is ProviderCheckDetail {
  return !!provider && !provider.endpoint && (provider.state === "warning" || provider.state === "broken");
}

function safeSetupUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * TASK-2728: what the key is for, how to make a new one and where to paste
 * it. Shared by the bell and the Health page so both say the same thing.
 */
export default function CredentialGuide({ provider, compact = false, onNavigate }: {
  provider: ProviderCheckDetail;
  compact?: boolean;
  /** Called when the paste link is followed (e.g. to close the bell). */
  onNavigate?: () => void;
}) {
  const setupUrl = safeSetupUrl(provider.setup_url);
  const text = compact ? "text-caption" : "text-body";
  return (
    <div className={`mt-1 space-y-1 break-words leading-relaxed text-white/70 [overflow-wrap:anywhere] ${text}`} data-credential-guide={provider.id}>
      {provider.description ? <p><span className="text-white/50">Used for: </span>{provider.description}</p> : null}
      {provider.credential_help ? <p><span className="text-white/50">New key: </span>{provider.credential_help}</p> : null}
      <div className="flex flex-wrap gap-x-4">
        {setupUrl ? (
          <a href={setupUrl} target="_blank" rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center gap-1 text-cyan-300 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300">
            Create a new key<ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        ) : null}
        <Link to={providerSettingsPath(provider.category ? { category: provider.category as ProviderDescriptor["category"] } : null)} onClick={onNavigate}
          className="inline-flex min-h-11 items-center text-cyan-300 underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-cyan-300">
          Paste it in Settings
        </Link>
      </div>
    </div>
  );
}
