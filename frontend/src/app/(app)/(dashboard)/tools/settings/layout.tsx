"use client";

import { usePathname } from "@/lib/routing";
import type { ReactNode } from "react";
import clsx from "clsx";
import { SaveBarScope } from "@/lib/ui/SaveBar";

/**
 * Settings shell: a single content column. The section bar above it is the
 * shared second bar (TASK-2174); this layout adds no menu of its own.
 *
 * The tabs scroll sideways when they don't fit, so no viewport ever gets a
 * page-tall menu above the content. `/settings` renders settings search
 * and the first Personal section (You) in the content column.
 */
export default function SettingsLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  // Most settings are simple forms that read best in a narrow column. A few
  // are data-dense (context budgets, quotas, navigation, the model catalog
  // with its bot chips, and System's two-column health grid) and use the full content width instead of the
  // shared 760px readable cap. Appearance's color cards and Host access's host
  // cards flow into a grid there (desktop uses the space). Bots > Tuning is a
  // settings table with a per-bot chip row.
  const isWide =
    pathname === "/bots/tuning" ||
    pathname === "/settings/appearance" ||
    pathname === "/settings/host-access" ||
    pathname === "/settings/helper-pcs" ||
    pathname === "/settings/context" ||
    pathname === "/settings/models" ||
    pathname === "/settings/search" ||
    pathname === "/settings/navigation";

  return (
    <div className="flex min-h-0 flex-col gap-4 pb-6">
      <main id="settings-main" className="min-w-0">
        <div className={clsx("mx-auto w-full", isWide ? "max-w-none" : "max-w-[760px]")}>
          {/* Every page here asks before leaving with unsaved text. */}
          <SaveBarScope>{children}</SaveBarScope>
        </div>
      </main>
    </div>
  );
}
