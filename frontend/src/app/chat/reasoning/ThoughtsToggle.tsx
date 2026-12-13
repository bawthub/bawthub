import { createContext, useContext } from "react";
import { Lightbulb } from "lucide-react";

/**
 * TASK-3118: one reply's finished thoughts, shown or tucked away. The
 * lightbulb in the reply's action row flips it; the thought rows read it.
 */
export type ThoughtsToggleState = { shown: boolean; toggle: () => void };

export const ThoughtsToggleContext = createContext<ThoughtsToggleState | null>(null);

export function useThoughtsToggle(): ThoughtsToggleState | null {
  return useContext(ThoughtsToggleContext);
}

/** Only on replies that had thinking (the turn provides the context then). */
export function ThoughtsToggleButton() {
  const thoughts = useThoughtsToggle();
  if (!thoughts) return null;
  const label = thoughts.shown ? "Hide thinking" : "Show thinking";
  return (
    <button
      type="button"
      onClick={thoughts.toggle}
      aria-pressed={thoughts.shown}
      aria-label={label}
      title={label}
      data-thoughts-toggle={thoughts.shown ? "on" : "off"}
      className={`p-0.5 rounded transition-colors ${
        thoughts.shown ? "text-amber-300 hover:text-amber-200" : "text-white/60 hover:bg-white/[0.08] hover:text-white"
      }`}
    >
      <Lightbulb className={`h-4 w-4 ${thoughts.shown ? "fill-amber-300/30" : ""}`} />
    </button>
  );
}
