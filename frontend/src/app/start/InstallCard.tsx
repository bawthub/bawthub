"use client";

import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { getSignInPosture, getVoiceStatus } from "@/app/setup/api";
import ComputerAccessRow from "@/app/computerAccess/ComputerAccessRow";
import Link from "@/lib/AppLink";
import { useIsAdmin } from "@/lib/useIsAdmin";
import { hardwareRows, jobsRow, searchRow, signInRow, voiceRow, type InstallRow, type ModelUse } from "./installRows";
import { CARD } from "./styles";
import { useStartJobModel } from "./useStartJobModel";
import { useFirstRun } from "./useFirstRun";

async function searchProvider(): Promise<string | null> {
  const response = await fetch("/api/chat/proxy/v1/status", { cache: "no-store" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const body = await response.json() as { dependencies?: { search_provider?: string | null } };
  return body.dependencies?.search_provider ?? null;
}

/** What the installer found and what this install runs on. */
export default function InstallCard({ use, bot }: { use: ModelUse | null; bot?: string }) {
  const facts = useFirstRun().data?.facts ?? {};
  const voice = useQuery({ queryKey: ["start", "voice"], queryFn: () => getVoiceStatus(), staleTime: Infinity });
  const signIn = useQuery({ queryKey: ["start", "sign-in"], queryFn: () => getSignInPosture(), staleTime: Infinity });
  const search = useQuery({ queryKey: ["start", "search"], queryFn: searchProvider, staleTime: Infinity });
  const isAdmin = useIsAdmin();
  const jobs = useStartJobModel(bot);
  const hardware = hardwareRows(facts, use);
  const rows = [...hardware, use?.row, jobs && jobsRow(jobs, isAdmin), voiceRow(voice.data), searchRow(search.data), signInRow(signIn.data)]
    .filter((row): row is InstallRow => !!row);
  return (
    <section aria-labelledby="start-install" className={CARD}>
      <div className="flex min-h-11 items-center justify-between gap-3 px-4 pt-2 sm:px-5">
        <h2 id="start-install" className="text-reading font-semibold text-white/90">This install</h2>
        <Link href="/settings" className="inline-flex min-h-11 items-center gap-1 text-label text-white/60 hover:text-white">
          Settings<ChevronRight className="h-4 w-4" aria-hidden="true" />
        </Link>
      </div>
      <dl className="mt-1">
        {rows.map((row) => (
          <div key={row.name} className="grid grid-cols-[104px_minmax(0,1fr)] gap-x-4 gap-y-1 border-t border-white/[0.06] px-4 py-3 sm:grid-cols-[128px_minmax(0,1fr)] sm:px-5">
            <dt className="text-body text-white/50">{row.name}</dt>
            <dd className="min-w-0 break-words text-body text-white/85">
              {row.value}
              {row.detail && <span className="mt-0.5 block text-white/55">{row.detail}</span>}
              {row.link && <Link href={row.link.href} className="inline-flex min-h-11 items-center text-cyan-200 underline-offset-4 hover:underline">{row.link.label}</Link>}
            </dd>
          </div>
        ))}
      </dl>
      {hardware.length > 0 && (
        <p className="border-t border-white/10 px-4 py-3 text-caption leading-5 text-white/55 sm:px-5">From the check the installer ran. It didn’t look at your files, apps or network.</p>
      )}
      <div className="border-t border-white/10 px-4 py-4 empty:hidden sm:px-5"><ComputerAccessRow canTurnOff boxed={false} /></div>
    </section>
  );
}
