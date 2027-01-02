"use client";

import { useEffect, useMemo, useState } from "react";
import RetryButton from "@/app/(app)/(dashboard)/tasks/_components/RetryButton";
import { Notice } from "@/lib/ui";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { useWorkspaceChatPane } from "@/app/chat/workspaceChatPane";
import { inNativeShell } from "@/lib/nativeShell";
import { useAppStore } from "@/lib/useAppStore";
import Link from "@/lib/AppLink";
import { getPalette } from "@/lib/botColorUtils";
import { usePathname } from "@/lib/routing";
import { dateLabel, isReportRunning, markReportOpened, offersPhone, reportHeading, type ReportHeading } from "@/lib/topicReports";
import { endpointScopeFor } from "@/app/models/endpointOptions";
import { useModelEndpoints } from "@/app/models/useModelEndpoints";
import { useBots, type BotRecord } from "@/lib/useBots";
import { viewerTimeZone } from "@/lib/viewerTimeZone";
import { helloLine, type Hello } from "./hello";
import InstallCard from "./InstallCard";
import { modelUse } from "./installRows";
import PhoneOffer from "./PhoneOffer";
import ReportCard from "./ReportCard";
import ReportPicker from "./ReportPicker";
import { loadReport, useReportLoader, useReportStore, useReportWatch } from "./reportStore";
import { useStartPane } from "./startPane";
import { PRIMARY, TEXT_LINK } from "./styles";
import { useFirstRun } from "./useFirstRun";

/** The first report and what this install runs on, beside the bot's chat. */
export default function StartPage() {
  const user = useAppStore((state) => state.selectedUser);
  const { bots, isLoading } = useBots();
  const firstRun = useFirstRun();
  const started = firstRun.data?.started ?? null;
  const mine = !!started && started.user_id.toLowerCase() === user.toLowerCase();
  const bot = (mine ? bots.find((row) => row.slug === started.bot_id) : undefined)
    ?? bots.find((row) => row.capabilities?.includes("coordinate")) ?? null;
  const slug = !firstRun.isPending && bot ? bot.slug : null;

  useEffect(() => {
    useStartPane.setState({ bot: slug });
    return () => useStartPane.setState({ bot: null });
  }, [slug]);

  if (isLoading || firstRun.isPending) return <div className="min-h-[60vh]" aria-busy="true" />;
  if (!bot) {
    return (
      <Shell heading={{ title: "Your install is ready", subtitle: "Here’s what BawtHub found." }}>
        <InstallCard use={null} />
      </Shell>
    );
  }
  // Another person or bot starts over: nothing carries across.
  return <BotStart key={`${user}\n${bot.slug}`} bot={bot} user={user} />;
}

function Shell({ heading, children, bar, past }: { heading: ReportHeading; children: React.ReactNode; bar?: React.ReactNode; /** There may be earlier reports to look back at. */ past?: boolean }) {
  return (
    <div className="@container">
      <main className="mx-auto max-w-[1240px] px-3 pb-8 pt-4 text-white sm:px-6 sm:pb-10 sm:pt-6">
        <header>
          <h1 className="text-heading font-semibold text-white/95">{heading.title}</h1>
          <p className="mt-1 text-body leading-6 text-white/60">{heading.subtitle}</p>
          {past && <Link href="/ops/reports" className={`inline-flex min-h-11 items-center text-body ${TEXT_LINK}`}>Past reports and costs</Link>}
        </header>
        <div className="mt-4 grid gap-4 @min-[1000px]:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] @min-[1000px]:items-start @min-[1000px]:[&>:first-child]:row-span-4">
          {children}
        </div>
      </main>
      {bar}
    </div>
  );
}

function BotStart({ bot, user }: { bot: BotRecord; user: string }) {
  useReportLoader(bot.slug);
  const watch = useReportWatch(bot.slug);
  const failed = useReportStore((state) => state.user === user && !!state.failed[bot.slug]);
  const report = watch?.report ?? null;

  const endpoints = useModelEndpoints(endpointScopeFor(bot.agent_backend)).data;
  const use = useMemo(() => {
    const route = endpoints?.find((row) => row.id === bot.endpoint_id);
    return route ? modelUse(route) : null;
  }, [endpoints, bot.endpoint_id]);

  // Decided once per visit: a report that lands while the page is open is still being read,
  // so its offer waits for the next one. Headlines nobody wrote up count as a report too.
  const [offerPhone, setOfferPhone] = useState<boolean | null>(null);
  if (watch !== undefined && offerPhone === null) {
    setOfferPhone(offersPhone(watch) && !inNativeShell());
  }

  const unread = report && !report.opened && !isReportRunning(report) ? report.id : null;
  useEffect(() => {
    if (unread) void markReportOpened(bot.slug, user, unread).catch(() => {});
  }, [unread, bot.slug, user]);

  if (watch === undefined) {
    return failed ? (
      <Shell heading={{ title: "Your install", subtitle: "Your report couldn’t be loaded just now." }}>
        <Notice tone="error" title="Your report couldn’t be loaded." action={<RetryButton onRetry={() => void loadReport(bot.slug)} />}>Nothing was lost.</Notice>
        <InstallCard use={use} bot={bot.slug} />
      </Shell>
    ) : <div className="min-h-[60vh]" aria-busy="true" />;
  }

  const reporting = !!watch && (!!report || watch.state === "on");
  const today = dateLabel(new Date().toISOString(), watch?.timezone ?? viewerTimeZone());
  const heading = reporting ? reportHeading(watch, { bot: bot.name, localModel: !!use?.local })
    : { title: "Your install is ready", subtitle: `${today}. Here’s what BawtHub found.` };
  return (
    <Shell heading={heading} past={!!report} bar={<HelloBar bot={bot} hello={helloLine(watch, bot.name)} />}>
      {reporting ? <ReportCard watch={watch} bot={bot.name} /> : <ReportPicker bot={bot.slug} />}
      {offerPhone && watch && <PhoneOffer bot={bot} declined={watch.phone_declined} />}
      <InstallCard use={use} bot={bot.slug} />
    </Shell>
  );
}

/** The way to the bot's chat where it isn't already beside the page. */
function HelloBar({ bot, hello }: { bot: BotRecord; hello: Hello }) {
  const { split, pinnedBot } = useWorkspaceChatPane(usePathname());
  const colors = useBotColors();
  if (split && pinnedBot === bot.slug) return null;
  return (
    <div className="sticky bottom-0 z-10 flex items-center gap-2.5 border-t border-white/12 bg-slate-900 px-3 pb-[max(8px,env(safe-area-inset-bottom))] pt-2">
      <BotChip name={bot.name} avatar={bot.avatar} avatarRender={bot.avatar_render} palette={getPalette(colors, bot.color)} size="sm" className="shrink-0" />
      <span className="min-w-0 flex-1 truncate text-body text-white/80">{hello.line}</span>
      <Link href={`/chat/${encodeURIComponent(bot.slug)}`} className={PRIMARY}>{hello.action}</Link>
    </div>
  );
}
