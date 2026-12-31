import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { NAVIGATION_QUERY_KEY, type NavigationSaveError, saveNavigationMenu, useNavigationQuery } from "@/lib/navigation/client";
import { newPageTile, pageOnHome, type PagePlace, pagePlace, withoutPage, withPage } from "@/lib/navigation/homePages";
import { menuDraftFrom } from "@/lib/navigation/menus";
import type { HomeMenuConfig, NavigationPayload } from "@/lib/navigation/types";
import { notifyRequestFailure } from "@/lib/notifications/notifyRequestFailure";

/** A page checked (with its tiles' place) or unchecked (null) in Edit Home. */
interface PageChange { key: string; place: PagePlace | null }

const applyChange = (home: HomeMenuConfig, { key, place }: PageChange) => place ? withPage(home, key, place) : withoutPage(home, key);

/**
 * The shared navigation with this person's page changes in it (TASK-4857). A
 * change shows at once and saves behind it, one at a time; one that fails goes
 * back to how it was.
 */
export function useHomePages() {
  const navigation = useNavigationQuery();
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState<readonly PageChange[]>([]);
  /** Tiles unchecked here, so checking one again puts it back as it was. */
  const removed = useRef(new Map<string, PagePlace>());
  const payload = useMemo<NavigationPayload>(
    () => saving.length ? { ...navigation.data, home: saving.reduce(applyChange, navigation.data.home) } : navigation.data,
    [navigation.data, saving],
  );

  const { mutate } = useMutation({
    scope: { id: "home-pages" },
    mutationFn: async (change: PageChange) => {
      const saveOnto = (base: NavigationPayload) => saveNavigationMenu("home", { ...menuDraftFrom(base, "home"), home: applyChange(base.home, change) });
      try {
        return await saveOnto(queryClient.getQueryData<NavigationPayload>(NAVIGATION_QUERY_KEY) ?? navigation.data);
      } catch (error) {
        // Home's menu was saved elsewhere meanwhile: make the same change to that one.
        const { current } = error as NavigationSaveError;
        if (!current) throw error;
        return await saveOnto(current);
      }
    },
    onSuccess: (saved) => { queryClient.setQueryData(NAVIGATION_QUERY_KEY, saved); },
    onError: (error) => { notifyRequestFailure(error, "Home's pages weren't saved. Try again."); },
    onSettled: (_saved, _error, change) => setSaving((changes) => changes.filter((other) => other !== change)),
  });

  const setPage = (key: string, on: boolean) => {
    if (pageOnHome(payload.home, key) === on) return;
    if (!on) removed.current.set(key, pagePlace(payload.home, key, removed.current));
    const change: PageChange = { key, place: on ? removed.current.get(key) ?? newPageTile(key) : null };
    setSaving((changes) => [...changes, change]);
    mutate(change);
  };

  return { payload, setPage };
}
