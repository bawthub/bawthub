import type { ReactElement } from "react";
import type { EmoteKind } from "./emoteState";

/** TASK-3574: one entry per mark. Drawn hand-style in a 80×64 box beside the
 *  head; animation classes live in avatarEmotes.css. */
export const EMOTE_REGISTRY: Record<EmoteKind, { label: string; svg: ReactElement }> = {
  thinking: {
    label: "Thinking",
    svg: (
      <svg viewBox="0 0 80 64" aria-hidden="true">
        <g fill="#fff" stroke="#9ad8ff" strokeWidth="2.5" strokeLinejoin="round">
          <circle className="avatar-emote-pop" cx="10" cy="58" r="3" />
          <circle className="avatar-emote-pop avatar-emote-d1" cx="18" cy="48" r="5" />
          <path className="avatar-emote-pop avatar-emote-d2" d="M30 40c-8 0-10-10-3-13-2-9 9-13 14-7 4-8 17-6 17 3 9-1 12 11 4 14 2 7-8 10-12 5-4 5-14 4-15-2z" />
        </g>
        <g fill="#1660c8">
          <circle className="avatar-emote-dot" cx="36" cy="27" r="3" />
          <circle className="avatar-emote-dot avatar-emote-d1" cx="45" cy="27" r="3" />
          <circle className="avatar-emote-dot avatar-emote-d2" cx="54" cy="27" r="3" />
        </g>
      </svg>
    ),
  },
  working: {
    label: "Working",
    svg: (
      <svg viewBox="0 0 80 64" aria-hidden="true">
        <path
          className="avatar-emote-spin"
          d="M40 32c2 0 3 2 3 3 0 3-3 5-6 5-4 0-7-4-7-8 0-6 5-10 10-10 7 0 12 6 12 13 0 8-7 15-15 15-10 0-18-8-18-18"
          fill="none" stroke="#b07cff" strokeWidth="3.5" strokeLinecap="round"
        />
      </svg>
    ),
  },
};
