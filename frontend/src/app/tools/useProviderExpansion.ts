import { useEffect, useRef, useState } from "react";
import { accountsForVendor, type ProviderDescriptor } from "@/app/providers/useProviders";
import { type ModelEndpoint } from "@/app/tools/api";
import { isProviderExpanded, loadProviderExpansion, providersWithPendingLogin, saveProviderExpansion } from "@/app/tools/modelCatalogPresentation";
import { readPendingBrowserLogin } from "@/app/providers/browserOauthPending";

interface ProviderEntry { key: string; endpoints: ModelEndpoint[] }

/** Which provider groups are open, remembered in this browser. */
export function useProviderExpansion(providers: ProviderEntry[], accounts: ProviderDescriptor[]) {
  const [providerExpansion, setProviderExpansionState] = useState<Record<string, boolean>>(() => loadProviderExpansion(typeof window === "undefined" ? null : window.localStorage));
  const setProviderExpansion = (update: (current: Record<string, boolean>) => Record<string, boolean>) =>
    setProviderExpansionState((current) => {
      const next = update(current);
      saveProviderExpansion(typeof window === "undefined" ? null : window.localStorage, next);
      return next;
    });
  const expansionShape = (provider: ProviderEntry) => ({ key: provider.key, models: provider.endpoints });
  // A pending browser login reopens its provider once, so the recovered sign-in
  // form isn't hidden in a collapsed group after a reload. Kept apart from the
  // saved choices: only an explicit toggle is persisted.
  const pendingLoginOpened = useRef(new Set<string>());
  const [recoveryOpen, setRecoveryOpen] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const keys = providersWithPendingLogin(
      providers.map((provider) => provider.key),
      (key) => accountsForVendor(key, accounts),
      (id) => readPendingBrowserLogin(id) !== null,
    ).filter((key) => !pendingLoginOpened.current.has(key));
    if (!keys.length) return;
    keys.forEach((key) => pendingLoginOpened.current.add(key));
    setRecoveryOpen((current) => new Set([...current, ...keys]));
  }, [providers, accounts]);
  const toggleProvider = (provider: ProviderEntry) => {
    const wasOpen = recoveryOpen.has(provider.key) || isProviderExpanded(expansionShape(provider), providerExpansion);
    if (recoveryOpen.has(provider.key)) {
      setRecoveryOpen((current) => new Set([...current].filter((key) => key !== provider.key)));
    }
    setProviderExpansion((current) => ({ ...current, [provider.key]: !wasOpen }));
  };

  return {
    toggleProvider,
    /** Opens a provider down to its accounts, without saving that as a choice. */
    openAccounts: (key: string) => setRecoveryOpen((current) => new Set([...current, key])),
    /** Open down to its accounts: a sign-in was left half done, or a key is needed. */
    isRecovering: (key: string) => recoveryOpen.has(key),
    isOpen: (provider: ProviderEntry) => recoveryOpen.has(provider.key) || isProviderExpanded(expansionShape(provider), providerExpansion),
  };
}
