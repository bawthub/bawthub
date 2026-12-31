import React from "react";
import type { WakeupClock } from "./controlResults";

/** A phone's closed wake-up card: the clock is never cut, only what follows it. Beside the open bot bar
 * the slot (`@container/wakeup-slot`) fits "10:15" but not "10:15am…", so it turns to the 24-hour clock.
 * That it's over ("Cancelled") stands alone there, in the narrower type. */
export function WakeupNarrowOutcome({ clock, ended, rest }: { clock?: WakeupClock; ended?: string; rest: string }) {
  if (ended) {
    return (
      <>
        <span className="@max-[5.5rem]/wakeup-slot:hidden">{ended}{rest && ` · ${rest}`}</span>
        <span className="hidden font-sans text-caption @max-[5.5rem]/wakeup-slot:inline">{ended}</span>
      </>
    );
  }
  if (!clock) return <>{rest}</>;
  return (
    <>
      <span className="@max-[4rem]/wakeup-slot:hidden">{clock.full}{rest && ` · ${rest}`}</span>
      <span className="hidden font-sans text-caption tabular-nums @max-[4rem]/wakeup-slot:inline">{clock.compact}</span>
    </>
  );
}
