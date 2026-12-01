"use client";

import Link from "@/lib/AppLink";
import { launcherStyleFor } from "@/lib/navigation/styles";
import type { ResolvedHomeTile } from "@/lib/navigation/types";
import clsx from "clsx";
import type { MouseEvent, ReactNode } from "react";

interface SharedProps {
  tile: ResolvedHomeTile;
  compact?: boolean;
  isActive?: boolean;
  isDimmed?: boolean;
}

type Props = SharedProps & (
  | { mode: "navigate"; onNavigate: (event: MouseEvent, href: string) => void }
  | { mode: "edit"; selected?: boolean; onSelect: () => void }
);

export default function HomeNavTileCard(props: Props) {
  const { tile, compact = false, isActive = false, isDimmed = false } = props;
  const style = launcherStyleFor(tile.launcherStyle);
  const className = clsx(
    "home-launcher__tile group relative flex w-full min-w-0 flex-col items-center justify-center rounded-2xl border bg-slate-900/60 px-3 py-4 backdrop-blur-sm transition-[transform,opacity,background-color,border-color,box-shadow] duration-200 ease-out focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-cyan-300",
    tile.wide && "home-launcher__tile--wide",
    compact && "home-launcher__tile--compact",
    isActive
      ? `scale-95 border-white/30 ${style.hoverGlow} brightness-110`
      : isDimmed
        ? "scale-95 border-white/5 opacity-30"
        : "border-white/10 hover:-translate-y-0.5 hover:border-white/25 hover:bg-slate-800/60 hover:shadow-[0_0_32px_-12px_rgba(103,232,249,0.35)] active:scale-95",
    props.mode === "edit" && props.selected && "bg-sky-400/[0.055]",
  );
  const content = tileContent(tile, style.gradient, isActive);

  if (props.mode === "edit") {
    return (
      <button type="button" className={className} onClick={props.onSelect} aria-pressed={props.selected}>
        {content}
      </button>
    );
  }

  if (tile.external) {
    return (
      <a href={tile.href} target="_blank" rel="noreferrer" className={className}>
        {content}
      </a>
    );
  }

  return (
    <Link href={tile.href} prefetch onClick={(event) => props.onNavigate(event, tile.href)} className={className}>
      {content}
    </Link>
  );
}

function tileContent(tile: ResolvedHomeTile, gradient: string, isActive: boolean): ReactNode {
  return (
    <>
      <div className={`absolute inset-0 rounded-2xl bg-gradient-to-br opacity-0 transition-opacity duration-200 group-hover:opacity-[0.07] group-active:opacity-[0.05] ${gradient}`} />
      <div
        aria-hidden="true"
        className={clsx(
          "home-tile-emoji relative shrink-0 select-none text-5xl transition-transform duration-200 sm:text-6xl",
          `tile-${tile.animationKey}`,
          isActive ? "scale-110" : "group-hover:scale-110 group-hover:-rotate-3",
        )}
        style={{ filter: "drop-shadow(0 4px 12px rgba(0,0,0,0.4))" }}
      >
        {tile.emoji}
      </div>
      <div className="home-launcher__copy relative min-w-0 text-center">
        <p className={clsx(
          "home-launcher__title mt-2 text-reading font-bold tracking-wide transition-colors duration-200 sm:text-title",
          isActive ? "text-white" : "text-white/90 group-hover:text-white",
        )}>
          {tile.label}
        </p>
        <p className="mt-1 text-caption leading-relaxed text-white/65 sm:text-label">
          {tile.description}
        </p>
      </div>
      {isActive ? (
        <div className="absolute inset-0 flex items-center justify-center rounded-2xl bg-black/20">
          <div className="h-7 w-7 animate-spin rounded-full border-2 border-transparent border-t-white" />
        </div>
      ) : null}
    </>
  );
}
