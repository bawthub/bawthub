"use client";

import { Keyboard } from "lucide-react";
import { FormSheet } from "@/lib/ui/FormSheet";
import { useNavigationQuery } from "@/lib/navigation/client";
import {
  detectShortcutPlatform,
  resolveNavigationShortcut,
  shortcutDisplayLabel,
} from "@/lib/navigation/shortcuts";

export default function ShortcutHelpDialog({ onClose }: { onClose: () => void }) {
  const navigation = useNavigationQuery();
  const platform = detectShortcutPlatform();
  const shortcuts = navigation.data.shortcuts
    .filter((shortcut) => shortcut.enabled)
    .map((shortcut) => resolveNavigationShortcut(shortcut, navigation.data))
    .filter((shortcut) => shortcut !== null);

  return (
    <FormSheet title="Keyboard shortcuts" description="Enabled shortcuts for your account, with Mac and Windows bindings."
      icon={<span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-cyan-300/10 text-cyan-200"><Keyboard className="h-5 w-5" /></span>}
      onClose={onClose}>
      <div className="mx-auto max-w-2xl space-y-4">
        <p className="text-body leading-relaxed text-white/65">
          Press <kbd className="font-semibold text-cyan-100">?</kbd> outside a text field to open this help. You can also use the View keybinds button in Navigation settings.
        </p>
        <div>
          <h3 className="mb-2 text-body font-semibold text-white/85">App shortcuts</h3>
          <ul className="divide-y divide-white/10 rounded-xl border border-white/10" aria-label="App shortcuts">
            <li className="flex min-h-14 items-center justify-between gap-3 px-4 py-3 text-body text-white/85"><span>Show this help</span><kbd className="rounded-lg border border-cyan-200/15 bg-cyan-300/[0.07] px-2 py-1 text-caption font-semibold text-cyan-100">?</kbd></li>
            <li className="flex min-h-14 items-center justify-between gap-3 px-4 py-3 text-body text-white/85"><span>Search</span><kbd className="rounded-lg border border-cyan-200/15 bg-cyan-300/[0.07] px-2 py-1 text-caption font-semibold text-cyan-100">{shortcutDisplayLabel("mod+KeyK", platform)}</kbd></li>
            <li className="flex min-h-14 items-center justify-between gap-3 px-4 py-3 text-body text-white/85"><span>Focus chat input <span className="block text-caption text-white/55">Outside fields, buttons and dialogs. With several chats open, it picks the pinned bot’s, or the one you used last. Configured navigation shortcuts take priority.</span></span><kbd className="rounded-lg border border-cyan-200/15 bg-cyan-300/[0.07] px-2 py-1 text-caption font-semibold text-cyan-100">Enter</kbd></li>
          </ul>
        </div>
        <div>
          <h3 className="mb-2 text-body font-semibold text-white/85">Navigation shortcuts</h3>
          {shortcuts.length === 0 ? (
            <p className="rounded-xl border border-white/10 p-4 text-body text-white/65">No enabled navigation shortcuts yet.</p>
          ) : (
            <ul className="divide-y divide-white/10 rounded-xl border border-white/10" aria-label="Enabled navigation shortcuts">
              {shortcuts.map((shortcut) => (
                <li key={shortcut.id} className="flex min-h-14 items-center justify-between gap-3 px-4 py-3">
                  <span className="min-w-0 text-body font-medium text-white/85">{shortcut.label}</span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <kbd className="rounded-lg border border-cyan-200/15 bg-cyan-300/[0.07] px-2 py-1 text-caption font-semibold text-cyan-100">{shortcutDisplayLabel(shortcut.chord, platform)}</kbd>
                    <span className="text-caption text-white/55">Mac {shortcutDisplayLabel(shortcut.chord, "mac")} · Win {shortcutDisplayLabel(shortcut.chord, "other")}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </FormSheet>
  );
}
