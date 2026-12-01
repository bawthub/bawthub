"use client";

import Link from "@/lib/AppLink";
import SettingsSearch from "./_components/SettingsSearch";

// Keep the settings search on its registered index; You opens the Users editor.
export default function SettingsIndexPage() {
  return (
    <div className="space-y-4">
      <SettingsSearch />
      <Link href="/settings/you" className="inline-flex min-h-11 items-center rounded-lg px-3 text-body font-medium text-cyan-200 hover:bg-white/10 focus-visible:ring-2 focus-visible:ring-cyan-300">
        You · Open your profile
      </Link>
    </div>
  );
}
