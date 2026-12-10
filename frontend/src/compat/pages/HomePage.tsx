/**
 * Vite SPA wrapper for the dashboard home page.
 *
 * The SPA renders HomeClient directly; navigation and favorites come from
 * the shared database-backed navigation payload.
 */

import PageShell from "@/app/_components/PageShell";
import HomeClient from "@/app/(app)/(dashboard)/HomeClient";
import { getDevHost } from "@/app/devSurface";

export default function HomePage() {
  return (
    <PageShell className="flex min-h-full flex-col py-4 lg:pt-3">
      <HomeClient devHost={getDevHost()} />
    </PageShell>
  );
}
