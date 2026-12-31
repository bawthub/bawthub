"use client";

import { Mic } from "lucide-react";
import { useAutoSendSetting } from "@/app/dictation/useAutoSendSetting";
import { MenuSwitchRow } from "../ComposerMenuSections";

/** The dictation switch as a row of the chat menu's Voice section (TASK-5032). */
export default function DictationMenuRow() {
  const { label, hint, warning, on, setOn } = useAutoSendSetting();
  return <MenuSwitchRow icon={Mic} label={label} hint={hint} warning={warning} checked={on} onChange={setOn} />;
}
