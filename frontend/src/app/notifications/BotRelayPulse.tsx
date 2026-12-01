"use client";

import { useEffect, useState, type CSSProperties } from "react";
import { useRelayParty } from "./InterBotRelay";
import { selectTalking, useBotRelayPulses } from "./useBotRelayPulses";

/** Matches the .bot-pulse-bubble[data-leaving] drift-off in globals.css. */
const BUBBLE_EXIT_MS = 320;

/**
 * Bot-bar echo of a bot→bot message (TASK-1108). Drop inside a `relative`
 * rounded avatar box; it draws over the avatar and never takes pointer events.
 *   send     ring ripples out in the bot's own colour (one-shot)
 *   receive  ring closes in, in the *sender's* colour, and the avatar glows
 *   talking  a typing bubble on the top-right corner: a brief flash for each
 *            async send, held while the bot waits for a waited send's reply
 *            (TASK-2512/2521)
 * Every effect stays within ~5px of the avatar so the 44px rail scrollport
 * never clips it. Motion lives in globals.css (.bot-pulse).
 */
export function BotRelayPulse({ slug }: { slug: string }) {
  const pulse = useBotRelayPulses((s) => s.pulses[slug]);
  const talking = useBotRelayPulses(selectTalking(slug));
  const self = useRelayParty(slug);
  const peer = useRelayParty(pulse?.peer ?? slug);
  // Keep the bubble mounted briefly after it settles so it drifts off.
  const [shown, setShown] = useState(talking);
  if (talking && !shown) setShown(true);
  const leaving = shown && !talking;
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setShown(false), BUBBLE_EXIT_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  const own = self.palette.accentColor;
  // Send = the bot's own colour going out; receive = the sender's colour coming in.
  const color = pulse?.kind === "receive" ? peer.palette.accentColor : own;
  return (
    <>
      {pulse && (
        <span key={pulse.id} aria-hidden className="bot-pulse" data-kind={pulse.kind}
          style={{ "--pulse-color": color } as CSSProperties}>
          <span className="bot-pulse-ring" />
        </span>
      )}
      {shown && (
        <span aria-hidden className="bot-pulse" data-kind="talking"
          style={{ "--pulse-color": own } as CSSProperties}>
          {/* Typing bubble: three dots read as "talking" at 10px; an icon doesn't. */}
          <span className="bot-pulse-bubble" data-leaving={leaving ? "" : undefined}>
            <i /><i /><i />
          </span>
        </span>
      )}
    </>
  );
}
