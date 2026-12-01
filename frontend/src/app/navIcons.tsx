import type { ComponentType } from "react";
import {
  ArrowCounterClockwise,
  Brain,
  BracketsCurly,
  ChatCircleDots,
  GearSix,
  HardDrives,
  PersonSimple,
  Robot,
  Scroll,
  ShieldWarning,
  UserCircle,
  Waveform,
  Wrench,
} from "@phosphor-icons/react";

type WeightedIcon = ComponentType<{
  className?: string;
  weight?: "regular" | "duotone";
}>;

type NavIconComponent = ComponentType<{ className?: string }>;

const withDuotone = (Icon: WeightedIcon): NavIconComponent => {
  const Wrapped = ({ className }: { className?: string }) => (
    <Icon className={className} weight="duotone" />
  );

  Wrapped.displayName = `NavIcon(${Icon.displayName || Icon.name || "Icon"})`;
  return Wrapped;
};

export const NavToolsIcon = withDuotone(Wrench);
export const NavUnraidIcon = withDuotone(HardDrives);
export const NavTurnLogsIcon = withDuotone(ArrowCounterClockwise);
export const NavToolsChatIcon = withDuotone(ChatCircleDots);
export const NavMemoryIcon = withDuotone(Brain);
export const NavTtsIcon = withDuotone(Waveform);
export const NavBotsIcon = withDuotone(Robot);
export const NavPromptsIcon = withDuotone(Scroll);
export const NavProfileIcon = withDuotone(UserCircle);
export const NavRawApiIcon = withDuotone(BracketsCurly);
export const NavSettingsIcon = withDuotone(GearSix);
export const NavAvatarIcon = withDuotone(PersonSimple);
export const NavApprovalIcon = withDuotone(ShieldWarning);
