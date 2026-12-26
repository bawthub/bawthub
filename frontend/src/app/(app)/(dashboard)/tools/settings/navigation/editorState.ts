"use client";

// Shared draft state + target helpers for the Home, Menu and Tools navigation
// editors. One implementation of draft/dirty/save/discard — editors only own
// their menu-specific tree operations.

import { KeyboardSensor, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState, type Dispatch, type SetStateAction } from "react";
import {
  NAVIGATION_QUERY_KEY,
  saveNavigationMenu,
  useNavigationQuery,
  type NavigationSaveError,
} from "@/lib/navigation/client";
import { menuDraftFrom, payloadWithMenuDraft } from "@/lib/navigation/menus";
import type {
  NavigationTarget,
  NavCustomDestination,
  NavigationMenuKey,
  NavigationMenuSaveRequest,
} from "@/lib/navigation/types";
import { isEmoji } from "@/lib/bots/BotAvatar";
import { randomUuid } from "@/lib/randomUuid";

export type CustomLinkForm = { label: string; href: string; emoji: string };
export const EMPTY_LINK_FORM: CustomLinkForm = { label: "", href: "", emoji: "🔗" };

export function useMenuDraft<K extends NavigationMenuKey>(menuKey: K) {
  const navigation = useNavigationQuery();
  const queryClient = useQueryClient();
  const [draftState, setDraftState] = useState<NavigationMenuSaveRequest<K> | null>(null);
  const [saveError, setSaveError] = useState<NavigationSaveError | null>(null);
  const draft = draftState ?? menuDraftFrom(navigation.data, menuKey);

  const setDraft: Dispatch<SetStateAction<NavigationMenuSaveRequest<K>>> = (action) => {
    setDraftState((current) => {
      const base = current ?? menuDraftFrom(navigation.data, menuKey);
      return typeof action === "function" ? action(base) : action;
    });
  };

  const dirty = useMemo(
    () => draftState !== null
      && JSON.stringify([draftState[menuKey], draftState.customDestinations])
        !== JSON.stringify([navigation.data[menuKey], navigation.data.customDestinations]),
    [draftState, menuKey, navigation.data],
  );

  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const mutation = useMutation({
    mutationFn: (request: NavigationMenuSaveRequest<K>) => saveNavigationMenu(menuKey, request),
    onSuccess: (payload) => {
      queryClient.setQueryData(NAVIGATION_QUERY_KEY, payload);
      setDraftState(null);
      setSaveError(null);
    },
    onError: (error: NavigationSaveError) => setSaveError(error),
  });

  return {
    navigation,
    draft,
    setDraft,
    draftPayload: payloadWithMenuDraft(navigation.data, menuKey, draft),
    dirty,
    saveError,
    saving: mutation.isPending,
    save: (onSaved?: () => void) => mutation.mutate(draft, { onSuccess: () => onSaved?.() }),
    /** For the page save bar: resolves false when the save failed (the error shows in the editor). */
    saveAsync: () => mutation.mutateAsync(draft).then(() => true, () => false),
    discard: () => {
      setDraftState(null);
      setSaveError(null);
    },
    addCustom: (custom: NavCustomDestination) => setDraft((current) => ({
      ...current,
      customDestinations: [...current.customDestinations, custom],
    })),
    patchCustom: (id: string, patch: Partial<NavCustomDestination>) => setDraft((current) => ({
      ...current,
      customDestinations: current.customDestinations.map((custom) => custom.id === id ? { ...custom, ...patch } : custom),
    })),
  };
}

export type MenuDraftEditor = ReturnType<typeof useMenuDraft>;

export function useEditorSensors() {
  return useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
}

export function uniqueId(prefix: string): string {
  return `${prefix}-${randomUuid()}`;
}

/** Base fields for a new menu item pointing at a catalog destination. */
export function destinationItem(prefix: string, destinationKey: string, params?: Record<string, string>, label?: string, emoji?: string) {
  return {
    id: uniqueId(prefix),
    target: { kind: "DESTINATION" as const, destinationKey, ...(params ? { params } : {}) },
    ...(label ? { label } : {}),
    ...(emoji ? { emoji } : {}),
  };
}

/** The bot's own avatar emoji, so a bot tile looks like that bot. Image avatars → undefined (catalog emoji). */
export function botEmoji(bots: Array<{ slug: string; avatar?: string | null }>, slug: string): string | undefined {
  const avatar = bots.find((bot) => bot.slug === slug)?.avatar?.trim();
  return avatar && isEmoji(avatar) ? avatar : undefined;
}

/** Base fields for a new menu item pointing at a custom destination. */
export function customItem(prefix: string, customId: string) {
  return { id: uniqueId(prefix), target: { kind: "CUSTOM" as const, customId } };
}

/** The custom destination a target points at, if any. */
export function customFor(target: NavigationTarget | undefined, customs: NavCustomDestination[]): NavCustomDestination | null {
  return target?.kind === "CUSTOM" ? customs.find((custom) => custom.id === target.customId) ?? null : null;
}

export function isExternalHref(value: string): boolean {
  return /^https?:\/\//i.test(value.trim());
}

export function isCustomHref(value: string): boolean {
  const href = value.trim();
  return (href.startsWith("/") && !href.startsWith("//")) || /^https?:\/\/\S+$/i.test(href);
}

export function customDestinationFrom(form: CustomLinkForm): NavCustomDestination | null {
  const href = form.href.trim();
  const label = form.label.trim();
  if (!label || !isCustomHref(href)) return null;
  const external = isExternalHref(href);
  return {
    id: uniqueId("custom"),
    kind: external ? "EXTERNAL" : "INTERNAL",
    label,
    description: external ? "External link" : "BawtHub link",
    path: external ? null : href,
    url: external ? href : null,
    icon: external ? "lucide:ExternalLink" : "lucide:Link",
    emoji: form.emoji.trim() || EMPTY_LINK_FORM.emoji,
    tone: "cyan",
    launcherStyle: "slate",
  };
}

export function botName(bots: Array<{ slug: string; name: string }>, slug: string): string {
  return bots.find((bot) => bot.slug === slug)?.name || slug;
}
