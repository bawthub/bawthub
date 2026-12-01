"use client";

import ToolsSubNav from "@/app/tools/ToolsSubNav";
import PageShell from "@/app/_components/PageShell";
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
      <PageShell className="pt-2">
        {children}
      </PageShell>
    </div>
  );
}
