"use client";

import { createElement, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, CircleHelp, Keyboard, Loader2, Pencil, Plus, Power, Trash2 } from "lucide-react";
import { FormSheet } from "@/lib/ui/FormSheet";
import { useCloseEditor } from "@/lib/ui/SaveBar";
import {
  NAVIGATION_QUERY_KEY,
  saveNavigationShortcuts,
  useNavigationQuery,
} from "@/lib/navigation/client";
import {
  SHORTCUT_SEQUENCE_TIMEOUT_MS,
  detectShortcutPlatform,
  encodePlatformShortcutChords,
  isBuiltInDefault,
  isReservedShortcut,
  parsePlatformShortcutInput,
  platformShortcutChords,
  resolveNavigationShortcut,
  shortcutConflict,
  shortcutDisplayLabel,
  shortcutEditorText,
  shortcutHasCommandModifier,
  shortcutRuntimeChord,
  shortcutStrokeFromEvent,
} from "@/lib/navigation/shortcuts";
import type { ShortcutPlatform } from "@/lib/navigation/shortcuts";
import type { NavigationPayload, NavigationShortcut, ShortcutTarget } from "@/lib/navigation/types";
import { APP_ACTIONS, actionIconRef } from "@/lib/appActions";
import { navigationTargetIdentities } from "@/lib/navigation/targets";
import { LibraryPanel } from "./editorKit";
import { useBots, type BotRecord } from "@/lib/useBots";
import { navigationIconFor } from "@/app/navigationIconRegistry";
import RowIconButton from "../_components/RowIconButton";
import ShortcutHelpDialog from "@/app/ShortcutHelpDialog";
import { randomUuid } from "@/lib/randomUuid";
import { Notice } from "@/lib/ui/Notice";

export default function ShortcutNavigationEditor() {
  const queryClient = useQueryClient();
  const navigation = useNavigationQuery();
  const { bots } = useBots();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resolved = useMemo(() => navigation.data.shortcuts.map((shortcut) => ({
    shortcut,
    resolved: resolveNavigationShortcut(shortcut, navigation.data),
  })), [navigation.data]);
  const userShortcuts = navigation.data.shortcuts.filter((shortcut) => shortcut.source === "USER");
  const editing = editingId ? navigation.data.shortcuts.find((shortcut) => shortcut.id === editingId) ?? null : null;

  const saveAll = useCallback(async (shortcuts: NavigationShortcut[]) => {
    const previous = queryClient.getQueryData<NavigationPayload>(NAVIGATION_QUERY_KEY);
    queryClient.setQueryData<NavigationPayload>(NAVIGATION_QUERY_KEY, (current) =>
      current ? { ...current, shortcuts } : current
    );
    setSaving(true);
    setError(null);
    try {
      const payload = await saveNavigationShortcuts({ shortcuts });
      queryClient.setQueryData(NAVIGATION_QUERY_KEY, payload);
      return true;
    } catch (caught) {
      if (previous) queryClient.setQueryData(NAVIGATION_QUERY_KEY, previous);
      setError(caught instanceof Error ? caught.message : "Failed to save shortcuts");
      return false;
    } finally {
      setSaving(false);
    }
  }, [queryClient]);

  const toggleShortcut = (shortcut: NavigationShortcut) => {
    if (shortcut.source === "GLOBAL") {
      const override: NavigationShortcut = {
        ...shortcut,
        id: newShortcutId(),
        enabled: !shortcut.enabled,
        source: "USER",
      };
      void saveAll([...userShortcuts, override]);
      return;
    }
    void saveAll(userShortcuts.map((entry) =>
      entry.id === shortcut.id ? { ...entry, enabled: !entry.enabled } : entry
    ));
  };

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-title font-semibold text-white">Keyboard shortcuts</h2>
          <p className="mt-1 max-w-2xl text-body leading-relaxed text-white/55">See where each shortcut goes and compare its Mac and Windows bindings. Edit either key independently; two-key sequences work too.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {saving ? <span className="inline-flex items-center gap-2 text-caption text-cyan-100/60"><Loader2 className="h-3.5 w-3.5 animate-spin" />Saving</span> : null}
          <button type="button" onClick={() => setHelpOpen(true)} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-white/15 px-4 text-body font-semibold text-white/75 transition hover:bg-white/[0.05] focus-visible:outline-2 focus-visible:outline-cyan-300"><CircleHelp className="h-4 w-4" />View keybinds <kbd className="text-caption text-cyan-100/65">?</kbd></button>
          <button type="button" onClick={() => setCreating(true)} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-cyan-300/20 bg-cyan-400/10 px-4 text-body font-semibold text-cyan-100 transition hover:bg-cyan-400/20 focus-visible:outline-2 focus-visible:outline-cyan-300 active:scale-[0.98]"><Plus className="h-4 w-4" />Add shortcut</button>
        </div>
      </div>

      {error ? <Notice tone="error">{error}</Notice> : null}

      <div className="@container rounded-2xl border border-cyan-200/[0.12] bg-black/15 p-2 sm:p-3">
        {resolved.length === 0 ? (
          <div className="flex min-h-44 flex-col items-center justify-center rounded-xl border border-dashed border-white/10 px-5 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-cyan-300/[0.07] text-cyan-200/60"><Keyboard className="h-5 w-5" /></span>
            <p className="mt-3 text-body font-semibold text-white/75">No custom shortcuts yet</p>
            <p className="mt-1 text-caption leading-relaxed text-white/50">Add a shortcut to jump to a page or bot, or to run an action.</p>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="hidden grid-cols-[minmax(0,1fr)_minmax(112px,160px)_minmax(112px,160px)_184px] gap-4 px-4 pb-1 text-caption font-semibold uppercase tracking-wider text-white/55 @[42rem]:grid" aria-hidden="true">
              <span>Target</span><span>Mac</span><span>Windows</span><span className="text-right">Actions</span>
            </div>
            {resolved.map(({ shortcut, resolved: destination }) => (
              <article key={shortcut.id} className={`grid min-w-0 gap-3 rounded-xl border border-white/[0.08] px-3 py-3 @[42rem]:grid-cols-[minmax(0,1fr)_minmax(112px,160px)_minmax(112px,160px)_184px] @[42rem]:items-center @[42rem]:gap-4 @[42rem]:px-4 ${shortcut.enabled ? "bg-white/[0.035]" : "bg-white/[0.015]"}`}>
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-white/[0.04] text-cyan-200/70">
                    {createElement(navigationIconFor(destination?.icon), { className: "h-4 w-4" })}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="text-body font-semibold text-white/90">{destination?.label ?? "Unavailable target"}</span>
                      {shortcut.source === "GLOBAL" ? <span className="rounded-full bg-violet-300/10 px-2 py-0.5 text-caption font-semibold uppercase tracking-wide text-violet-200/85">Default</span> : null}
                      <span className={`rounded-full px-2 py-0.5 text-caption font-semibold uppercase tracking-wide ${shortcut.enabled ? "bg-emerald-300/10 text-emerald-200" : "bg-white/[0.06] text-white/60"}`}>{shortcut.enabled ? "On" : "Off"}</span>
                    </div>
                    <span className="mt-1 block text-caption [overflow-wrap:anywhere] text-white/55">{destination?.detail ?? "This target no longer exists"}</span>
                  </div>
                </div>
                <div className="grid min-w-0 grid-cols-2 gap-2 @[42rem]:contents">
                  {(["mac", "other"] as const).map((platform) => (
                    <div key={platform} role="group" aria-label={`${platform === "mac" ? "Mac" : "Windows"} binding`} className="min-w-0">
                      <span aria-hidden="true" className="mb-1 block text-caption font-semibold uppercase tracking-wide text-white/55 @[42rem]:hidden">{platform === "mac" ? "Mac" : "Windows"}</span>
                      <kbd className={`inline-flex min-h-10 min-w-12 max-w-full items-center rounded-lg border px-2.5 py-1.5 text-reading font-semibold leading-snug break-words ${shortcut.enabled ? "border-cyan-200/20 bg-cyan-300/[0.08] text-cyan-100" : "border-white/10 bg-white/[0.025] text-white/60"}`}>{shortcutDisplayLabel(shortcut.chord, platform)}</kbd>
                    </div>
                  ))}
                </div>
                <div className="flex items-center justify-end gap-1 border-t border-white/[0.07] pt-2 @[42rem]:border-0 @[42rem]:pt-0">
                  <RowIconButton label={shortcut.enabled ? "Disable shortcut" : "Enable shortcut"} onClick={() => toggleShortcut(shortcut)}><Power className={`h-4 w-4 ${shortcut.enabled ? "text-emerald-300" : "text-white/50"}`} /></RowIconButton>
                  {shortcut.source === "USER" || isBuiltInDefault(shortcut) ? (
                    <button type="button" onClick={() => setEditingId(shortcut.id)} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-white/15 px-3 text-body font-semibold text-white/80 transition hover:bg-white/[0.07] hover:text-white focus-visible:outline-2 focus-visible:outline-cyan-300"><Pencil className="h-4 w-4" />Edit</button>
                  ) : null}
                  {shortcut.source === "USER" ? <>
                    <RowIconButton label="Delete shortcut" onClick={() => void saveAll(userShortcuts.filter((entry) => entry.id !== shortcut.id))}><Trash2 className="h-4 w-4 text-rose-300" /></RowIconButton>
                  </> : null}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      <Notice tone="info" size="sm">
        <strong className="text-cyan-100/85">Protected:</strong> Spotlight, browser/OS shortcuts, Escape, subtitles, performance overlay, and turn-log navigation cannot be reassigned. Bare keys never fire while you’re typing.
      </Notice>

      {helpOpen ? <ShortcutHelpDialog onClose={() => setHelpOpen(false)} /> : null}
      {(creating || editing) ? (
        <ShortcutForm
          existing={editing}
          payload={navigation.data}
          bots={bots}
          shortcuts={navigation.data.shortcuts}
          onClose={() => { setCreating(false); setEditingId(null); }}
          onSave={async (shortcut) => {
            // Editing a built-in default saves the user's own row for that
            // action, which replaces the default (TASK-2928).
            const next = editing && editing.source === "GLOBAL"
              ? [...userShortcuts, { ...shortcut, id: newShortcutId() }]
              : editing
              ? userShortcuts.map((entry) => entry.id === editing.id ? shortcut : entry)
              : [...userShortcuts, shortcut];
            if (await saveAll(next)) {
              setCreating(false);
              setEditingId(null);
            }
          }}
        />
      ) : null}
    </section>
  );
}

function ShortcutForm({ existing, payload, bots, shortcuts, onClose, onSave }: {
  existing: NavigationShortcut | null;
  payload: NavigationPayload;
  bots: BotRecord[];
  shortcuts: NavigationShortcut[];
  onClose: () => void;
  onSave: (shortcut: NavigationShortcut) => Promise<void>;
}) {
  const initialChords = platformShortcutChords(existing?.chord ?? "");
  const [macChord, setMacChord] = useState(shortcutEditorText(initialChords.mac, "mac"));
  const [windowsChord, setWindowsChord] = useState(shortcutEditorText(initialChords.other, "other"));
  const [target, setTarget] = useState<ShortcutTarget | null>(existing?.target ?? null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const entered = JSON.stringify([macChord, windowsChord, target]);
  const [opened] = useState(entered);
  const close = useCloseEditor(entered !== opened, onClose);

  const usedTargets = useMemo(() => navigationTargetIdentities(target && target.kind !== "ACTION" ? [{ target }] : []), [target]);

  const submit = async () => {
    const mac = macChord.trim() ? parsePlatformShortcutInput(macChord, "mac") : "";
    const windows = windowsChord.trim() ? parsePlatformShortcutInput(windowsChord, "other") : "";
    const encoded = mac !== null && windows !== null ? encodePlatformShortcutChords(mac, windows) : null;
    if (!encoded) { setError("Enter a valid shortcut for Mac, Windows, or both (e.g. Cmd+Option+G or Alt+G)."); return; }
    if (isReservedShortcut(encoded)) { setError("One of those keys is reserved by BawtHub, your browser, or the operating system. Mac ⌘+1–9 switches tabs."); return; }
    if (shortcuts.some((shortcut) => shortcut.id !== existing?.id && shortcutConflict(shortcut.chord, encoded))) { setError("That shortcut conflicts with another shortcut on Mac or Windows."); return; }
    if (!target) { setError("Choose what this shortcut should do."); return; }
    setSubmitting(true);
    await onSave({ id: existing?.id ?? newShortcutId(), chord: encoded, target, enabled: existing?.enabled ?? true, source: "USER" });
    setSubmitting(false);
  };
  const hasAny = macChord.trim().length > 0 || windowsChord.trim().length > 0;

  return (
    <FormSheet title={existing ? "Edit shortcut" : "Add shortcut"} description="Choose a shortcut for Mac, Windows, or both, then pick an action or a destination." icon={<span className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-300/10 text-cyan-200"><Keyboard className="h-5 w-5" /></span>} onClose={close}
      toolbar={<div className="space-y-2">
        <div className="flex items-center justify-between gap-3">
          <span className="min-w-0 text-caption leading-relaxed text-white/60" aria-live="polite">{!hasAny ? "Enter at least one shortcut to save." : !target ? "Choose an action or a destination to enable Save." : "Ready to save."}</span>
          <button type="button" onClick={() => void submit()} disabled={submitting || !hasAny || !target} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl border border-cyan-300/20 bg-cyan-400/10 px-4 text-body font-semibold text-cyan-100 hover:bg-cyan-400/20 focus-visible:outline-2 focus-visible:outline-cyan-300 disabled:cursor-not-allowed disabled:opacity-40">{submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}{existing ? "Save changes" : "Add shortcut"}</button>
        </div>
        {error ? <p role="alert" className="text-body text-rose-200">{error}</p> : null}
      </div>}>
      <div className="mx-auto max-w-3xl space-y-5">
        <div className="space-y-3">
          <PlatformShortcutField platform="other" label="Windows" value={windowsChord} onChange={(value) => { setWindowsChord(value); setError(null); }} />
          <PlatformShortcutField platform="mac" label="Mac" value={macChord} onChange={(value) => { setMacChord(value); setError(null); }} />
          <p className="text-caption leading-relaxed text-white/55">Set either key, or both. Type a key like Alt+G or Cmd+Option+G, or record it with a keyboard. When recording for the other platform, keys follow hand position. Browser and OS shortcuts (including Mac ⌘+1–9) cannot be reassigned.</p>
        </div>

        <div>
          <span className="text-body font-semibold text-white/80">Target</span>
          <p className="mt-1 text-caption text-white/45">{target ? `Selected: ${resolveNavigationShortcut({ id: "preview", chord: "KeyG", target, enabled: true, source: "USER" }, payload)?.label ?? "Site link"}` : "Select an action or a destination below."}</p>
          <div role="group" aria-label="Actions" className="mt-3 rounded-xl border border-white/10 bg-black/15 p-3">
            <span className="text-caption font-semibold uppercase tracking-wider text-white/55">Actions</span>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {APP_ACTIONS.map((action) => {
                const selected = target?.kind === "ACTION" && target.actionId === action.id;
                return (
                  <button key={action.id} type="button" aria-pressed={selected} onClick={() => { setTarget({ kind: "ACTION", actionId: action.id }); setError(null); }}
                    className={`flex min-h-11 items-center gap-3 rounded-xl border px-3 py-2 text-left transition focus-visible:outline-2 focus-visible:outline-cyan-300 ${selected ? "border-cyan-300/45 bg-cyan-300/10" : "border-white/10 hover:bg-white/[0.05]"}`}>
                    {createElement(navigationIconFor(actionIconRef(action)), { className: "h-4 w-4 shrink-0 text-cyan-200" })}
                    <span className="min-w-0">
                      <span className="block text-body font-semibold text-white/85">{action.label}</span>
                      <span className="block text-caption text-white/55">{action.description}</span>
                    </span>
                    {selected ? <Check className="ml-auto h-4 w-4 shrink-0 text-cyan-200" /> : null}
                  </button>
                );
              })}
            </div>
          </div>
          <div className="mt-3 rounded-xl border border-white/10 bg-black/15 p-3">
            <LibraryPanel catalog={payload.catalog} usedTargets={usedTargets} bots={bots}
              onAddDestination={(destinationKey, params) => { setTarget({ kind: "DESTINATION", destinationKey, ...(params ? { params } : {}) }); setError(null); }}
              onAddPath={(path) => { setTarget({ kind: "PATH", path }); setError(null); }}
              customDestinations={payload.customDestinations}
              onSelectCustom={(customId) => { setTarget({ kind: "CUSTOM", customId }); setError(null); }}
              renderIcon={(destination) => createElement(navigationIconFor(destination.icon), { className: "h-4 w-4 text-cyan-200" })}
              pagesIcon={<Keyboard className="h-3.5 w-3.5" />} idPrefix="shortcut-navigation"
              emptyText="Every available page is selected." botHint="Pick a bot for Chat or Voice." roomy />
          </div>
        </div>
      </div>
    </FormSheet>
  );
}

function PlatformShortcutField({ platform, label, value, onChange }: {
  platform: ShortcutPlatform; label: string; value: string; onChange: (value: string) => void;
}) {
  const [recording, setRecording] = useState(false);
  // Record is offered on every device: touch devices may have a hardware keyboard (TASK-2669).
  // A soft keyboard sends "Unidentified"/229, which ends recording and focuses the field for typing.
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const originalRef = useRef(value);
  const strokesRef = useRef<string[]>(parsePlatformShortcutInput(value, platform)?.split(" ") ?? []);

  const cancelRecording = () => { onChange(originalRef.current); setRecording(false); };

  useEffect(() => { if (!recording) strokesRef.current = parsePlatformShortcutInput(value, platform)?.split(" ") ?? []; }, [value, platform, recording]);
  useEffect(() => {
    if (!recording) return;
    const stop = () => { setRecording(false); if (timerRef.current) clearTimeout(timerRef.current); timerRef.current = null; };
    // Ending without a captured stroke restores the previous binding.
    const finish = () => { if (strokesRef.current.length === 0) onChange(originalRef.current); stop(); };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Unidentified" || event.keyCode === 229 || event.isComposing) {
        // A soft keyboard can't be recorded: fall back to typing in the field.
        finish();
        inputRef.current?.focus();
        return;
      }
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.code === "Escape") { onChange(originalRef.current); stop(); return; }
      // Bare Enter/Space on the focused Cancel button activates Cancel instead of being recorded;
      // those keys can still be bound by typing them or by recording with focus elsewhere.
      const onCancel = document.activeElement instanceof HTMLElement && document.activeElement.hasAttribute("data-shortcut-recorder")
        && fieldRef.current?.contains(document.activeElement);
      if (onCancel && (event.code === "Enter" || event.code === "NumpadEnter" || event.code === "Space")
        && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
        onChange(originalRef.current); stop(); return;
      }
      if (event.code === "Backspace") { strokesRef.current = []; onChange(""); return; }
      const source = detectShortcutPlatform();
      const captured = shortcutStrokeFromEvent(event, source, source === platform ? "semantic" : "positional");
      if (!captured) return;
      const stroke = source === platform ? captured : shortcutRuntimeChord(captured, platform);
      const next = [...strokesRef.current, stroke].slice(-2);
      strokesRef.current = next;
      onChange(shortcutEditorText(next.join(" "), platform));
      if (timerRef.current) clearTimeout(timerRef.current);
      if (shortcutHasCommandModifier(stroke) || next.length === 2) stop();
      else timerRef.current = setTimeout(stop, SHORTCUT_SEQUENCE_TIMEOUT_MS);
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!fieldRef.current?.contains(event.target as Node)) finish();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("blur", finish);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("blur", finish);
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [onChange, recording, platform]);

  return (
    <div ref={fieldRef}>
      <label htmlFor={`shortcut-${platform}`} className="text-body font-semibold text-white/80">{label} binding</label>
      <div className="mt-2 flex items-center gap-2">
        <input ref={inputRef} id={`shortcut-${platform}`} type="text" value={value} onChange={(event) => onChange(event.target.value)} placeholder={platform === "mac" ? "Cmd+Option+G" : "Alt+G"} autoCapitalize="off" autoComplete="off" spellCheck={false}
          className="min-h-11 min-w-0 flex-1 rounded-xl border border-white/15 bg-black/15 px-3 text-reading text-white focus-visible:outline-2 focus-visible:outline-cyan-300" />
        <button type="button" data-shortcut-recorder aria-pressed={recording} aria-label={recording ? `Stop recording ${label} binding` : `Record ${label} binding`}
          onClick={() => { if (recording) { cancelRecording(); return; } originalRef.current = value; strokesRef.current = []; onChange(""); setRecording(true); }}
          className={`min-h-11 shrink-0 rounded-xl border px-3 text-body font-semibold focus-visible:outline-2 focus-visible:outline-cyan-300 ${recording ? "border-cyan-300/45 bg-cyan-300/10 text-cyan-100" : "border-white/15 text-white/75 hover:bg-white/[0.05]"}`}>
          {recording ? "Cancel" : "Record"}
        </button>
      </div>
      {recording ? <p className="mt-1 text-caption text-cyan-100/75" aria-live="polite">Press keys… one modified key or two bare keys. Esc, Cancel or tapping elsewhere stops.</p> : null}
    </div>
  );
}

function newShortcutId(): string {
  return `shortcut-${randomUuid()}`;
}
