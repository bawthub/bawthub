"use client";

import ComputerAccessRow from "@/app/computerAccess/ComputerAccessRow";
import SectionHeader from "../_components/SectionHeader";

/** Settings > Computer access (TASK-4785): the switch and its state; the popup says what it gives. */
export default function ComputerAccessPage() {
  return (
    <div>
      <SectionHeader title="Computer access" description="Whether bots can work on the computer BawtHub runs on: its files, its programs and BawtHub itself." />
      <ComputerAccessRow canTurnOff heading="h2" />
    </div>
  );
}
