import { Bot, Heart, KeyRound, ListChecks, Newspaper, ServerCog, UserRoundCog } from "lucide-react";
import { type ComponentType } from "react";

export interface WizardStep {
  title: string;
  shortTitle: string;
  description: string;
  icon: ComponentType<{ className?: string }>;
}

/** The steps after the account, which comes first only on an install without a user. */
export const MAIN_STEPS = ["connect", "bots", "backup-key", "first-job"] as const;
export type MainStep = (typeof MAIN_STEPS)[number];
export type StepName = "account" | MainStep;

/** Connect writes its own heading, so it only has a name here. */
export const STEPS: Record<StepName, WizardStep> = {
  account: {
    title: "Your account",
    shortTitle: "Account",
    description: "The first account is the administrator. You can add a password or passkey, or change them, any time under Settings › Profile.",
    icon: UserRoundCog,
  },
  connect: { title: "", shortTitle: "Connect", description: "", icon: ServerCog },
  bots: {
    title: "Choose your bots",
    shortTitle: "Bots",
    description: "Pick from the starter lineup or create your own bot.",
    icon: Bot,
  },
  "backup-key": {
    title: "Save your recovery file",
    shortTitle: "Backups",
    description: "BawtHub backs itself up every night. After you confirm you’ve saved this file, it encrypts each new backup and keeps the keys out of it. You need the file to open one on another computer.",
    icon: KeyRound,
  },
  "first-job": {
    title: "Review and finish",
    shortTitle: "Finish",
    description: "Review your choices, then create your selected bots or custom bot and enter BawtHub.",
    icon: ListChecks,
  },
};

/** The last step for someone to talk to. */
export const COMPANION_STEP: WizardStep = {
  title: "Meet your companion",
  shortTitle: "Meet",
  description: "Give them a name, a look and a personality. You can change all of it later.",
  icon: Heart,
};

/** The last step of a new install; one that already has bots keeps the plain review. */
export const firstJobStep = (bot: string | null): WizardStep => ({
  title: `What should ${bot ?? "your bot"} keep an eye on?`,
  shortTitle: "First job",
  description: `Name a topic and ${bot ?? "your bot"} writes you a short report every day, starting with one right now.`,
  icon: Newspaper,
});
