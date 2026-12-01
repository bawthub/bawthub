"use client";

import PageShell from "@/app/_components/PageShell";
import StudioSubNav from "./StudioSubNav";

export default function StudioLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <div className="tools-surface">
      <PageShell className="pt-2">
        <StudioSubNav />
        {children}
      </PageShell>
    </div>
  );
}
