"use client";

/**
 * TASK-4685: who checks a card's finished work. The card's one-line "With X"
 * and the popup's "Who works on it" / "Coordinator" pair, whose picker lists
 * the bots that hold the `coordinate` capability, less the one doing the work.
 */

import { useId, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { AgentTask } from "@/app/tasks/api";
import { STATUS_META } from "@/app/tasks/taskStatus";
import { getPalette } from "@/lib/botColorUtils";
import { BotAvatar } from "@/lib/bots/BotAvatar";
import { BotChip } from "@/lib/bots/BotChip";
import { useBotColors } from "@/lib/bots/useBotColors";
import { Select, type SelectOption } from "@/lib/ui";
import { useBotBySlug, useBots, type BotRecord } from "@/lib/useBots";
import { coordinatorChoices, coordinatorStatus } from "./taskCoordinatorView";

type Card = Pick<AgentTask, "status" | "agentBotId" | "coordinatorBotId">;

function CoordinatorChip({ slug, size = "xs" }: { slug: string; size?: "xs" | "sm" }) {
  const { bot } = useBotBySlug(slug);
  const colorMap = useBotColors();
  return (
    <BotChip
      name={bot?.name || slug}
      avatar={bot?.avatar}
      palette={bot ? getPalette(colorMap, bot.color) : null}
      size={size}
      truncateName
      className="min-w-0"
    />
  );
}

/** The card footer's coordinator: who has a review, or who will get it. Shown when `showsCoordinator`. */
export function CoordinatorLine({ status, coordinatorBotId }: Omit<Card, "agentBotId">) {
  if (!coordinatorBotId) return <span className="text-caption text-white/70">Finding a coordinator</span>;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-caption text-white/70">
      {status === "REVIEW" ? "With" : "Coordinator"} <CoordinatorChip slug={coordinatorBotId} />
    </span>
  );
}

const ROLE_LABEL = "mb-1.5 block text-caption font-medium text-white/70";
const AUTOMATIC = "";

export function TaskRoles({ task, worker, editable, onChoose }: {
  task: Card;
  /** The assigned bot's button; null = nobody has it. */
  worker: ReactNode;
  editable: boolean;
  onChoose: (coordinatorBotId: string | null) => void;
}) {
  const labelId = useId();
  const { bots } = useBots({ includeInactive: true });
  const colorMap = useBotColors();
  const { coordinatorBotId: current } = task;
  const closed = STATUS_META[task.status].group !== "open";
  const nameOf = (slug: string) => bots.find((bot) => bot.slug === slug)?.name || slug;
  const icon = (bot: BotRecord | undefined) => (
    <BotAvatar avatar={bot?.avatar} palette={bot ? getPalette(colorMap, bot.color) : null} size="xs" />
  );
  const options: SelectOption[] = [
    ...coordinatorChoices(bots, task).map((slug) => ({
      value: slug, label: nameOf(slug), icon: icon(bots.find((bot) => bot.slug === slug)),
    })),
    {
      value: AUTOMATIC,
      label: "Automatic",
      description: task.status === "REVIEW" ? "Choose a replacement during review." : "Clear the name. A coordinator still checks.",
      disabled: task.status === "REVIEW",
    },
  ];
  const sentence = coordinatorStatus(task.status, current ? nameOf(current) : null);

  return (
    <section className="@container">
      <div className="grid grid-cols-[2fr_3fr] gap-2 max-[350px]:grid-cols-1 @[28rem]:grid-cols-2 @[28rem]:gap-3">
        <div className="min-w-0">
          <span className={ROLE_LABEL}>Who works on it</span>
          <div className="flex min-h-11 items-center">{worker ?? <span className="text-label text-white/60">Nobody yet</span>}</div>
        </div>
        {(!closed || current) && (
          <div className="min-w-0">
            <span id={labelId} className={ROLE_LABEL}>Coordinator</span>
            {editable && !closed ? (
              <Select
                value={current ?? AUTOMATIC}
                onChange={(slug) => {
                  if (slug !== (current ?? AUTOMATIC)) onChoose(slug || null);
                }}
                options={options}
                ariaLabel={`Coordinator: ${current ? nameOf(current) : "Automatic"}`}
                align="end"
                menuMinWidth={280}
                className="w-full"
                triggerClassName="w-full rounded-[10px] focus-visible:ring-2 focus-visible:ring-sky-300/70"
                renderTrigger={({ open }) => (
                  <span className={`flex min-h-11 w-full min-w-0 items-center justify-between gap-1.5 rounded-[10px] border bg-black/20 px-3 py-1.5 text-label text-white/90 transition-colors hover:bg-white/[0.07] ${open ? "border-sky-300" : "border-white/15"}`}>
                    {current ? <CoordinatorChip slug={current} /> : "Automatic"}
                    <ChevronDown className={`h-4 w-4 shrink-0 text-white/60 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
                  </span>
                )}
              />
            ) : (
              <div className="flex min-h-11 items-center text-label text-white/85">
                {current ? <CoordinatorChip slug={current} /> : "Automatic"}
              </div>
            )}
          </div>
        )}
      </div>
      {!closed && <p role="status" className="mt-2 text-label leading-relaxed text-white/75">{sentence}</p>}
    </section>
  );
}
