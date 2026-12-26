"use client";

import ToolsSubNav from "@/app/tools/ToolsSubNav";
import PageShell from "@/app/_components/PageShell";
import InstallFeatureGate from "@/app/InstallFeatureGate";
import { getNavPageConfig } from "@/lib/navPageConfig";
import { usePathname } from "@/lib/routing";

export default function ToolsLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const pathname = usePathname();
  const pageConfig = getNavPageConfig(pathname);

  return (
    <div className="tools-surface">
      {pageConfig.pageOwnedSubNav ? null : <ToolsSubNav />}
      {/* Voices rows end in an Add column the floating arrow would cover (TASK-3711). */}
      <PageShell className="pt-2" noScrollButton={pathname.startsWith("/voice/voices")}>
        <InstallFeatureGate>{children}</InstallFeatureGate>
      </PageShell>
    </div>
  );
}
