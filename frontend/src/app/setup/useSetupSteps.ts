import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { guardNavigation, useBackClosesViewer } from "@/lib/navigationGuard";
import { openModalOverlays, subscribeModalOverlays } from "@/lib/ui/overlayStack";
import { MAIN_STEPS, type MainStep } from "./wizardSteps";
import { readStoredStep, STEP_STORAGE_KEY } from "./wizardStorage";

const entryStep = (state: unknown): MainStep | undefined => {
  const step = (state as { setupStep?: unknown } | null)?.setupStep;
  return MAIN_STEPS.find((name) => name === step);
};

/**
 * Which step Setup is on. Each step is its own history entry, in order from the
 * first, so the browser's or phone's Back and Forward move between steps and a
 * reload keeps the one on screen. A dialog open over a step closes first. The
 * owner's account has no entry: once it is made, Back can't return to it.
 */
export function useSetupSteps(startAt: MainStep | null) {
  const location = useLocation();
  const navigate = useNavigate();
  const { pathname, search, hash, state, key } = location;
  const shown = entryStep(state);
  const [first] = useState<MainStep>(() => startAt ?? shown ?? readStoredStep());
  /** An entry left in front by a Setup that has finished since; Forward reaches it. */
  const [finished] = useState(() => shown !== undefined && window.localStorage.getItem(STEP_STORAGE_KEY) === null);
  /** The entry Setup opened on, until the ones it needs are in place. */
  const [openedOn] = useState(key);
  const seeded = useRef(false);
  /** A step was asked for and isn't on screen yet; a second click must not ask twice. */
  const moving = useRef(false);
  /** Setup is over: where to go once its later steps are behind us, and the step to show until then. */
  const [leaving, setLeaving] = useState<{ to: string; from: MainStep } | null>(null);
  const step = leaving?.from ?? (key === openedOn ? undefined : shown) ?? first;

  useBackClosesViewer(useSyncExternalStore(subscribeModalOverlays, openModalOverlays) > 0);

  const put = useCallback((name: MainStep, replace = false) => {
    navigate({ pathname, search, hash }, { replace, state: { ...(state as object | null), setupStep: name } });
  }, [navigate, pathname, search, hash, state]);

  // Coming back to a half-done Setup in a new tab still gives Back every earlier step.
  // Not a layout effect: the router starts listening in its own, after this one's.
  useEffect(() => {
    if (seeded.current) return;
    seeded.current = true;
    if (finished) {
      navigate("/", { replace: true });
      return;
    }
    if (shown === first) return;
    const base = shown ?? MAIN_STEPS[0];
    put(base, true);
    for (const name of MAIN_STEPS.slice(MAIN_STEPS.indexOf(base) + 1, MAIN_STEPS.indexOf(first) + 1)) put(name);
  }, [finished, first, navigate, put, shown]);

  useEffect(() => { moving.current = false; }, [key]);

  useEffect(() => {
    if (!leaving && !finished) window.localStorage.setItem(STEP_STORAGE_KEY, step);
  }, [finished, leaving, step]);

  // The same Back a held Setup refuses, so only once this commit has let go of it.
  useEffect(() => {
    if (!leaving) return;
    const behind = MAIN_STEPS.indexOf(shown ?? MAIN_STEPS[0]);
    if (behind > 0) navigate(-behind);
    else navigate(leaving.to, { replace: true });
  }, [leaving, navigate, shown]);

  const goToStep = (name: MainStep) => {
    const delta = MAIN_STEPS.indexOf(name) - MAIN_STEPS.indexOf(step);
    if (moving.current || delta === 0) return;
    moving.current = true;
    if (delta < 0) navigate(delta);
    else put(name);
  };

  /** Ends Setup at `to`, leaving none of its steps for Back to return to. */
  const leaveSetup = (to: string) => setLeaving({ to, from: step });

  return { step, goToStep, leaveSetup, leaving: leaving !== null };
}

/** Back stays put while the bots are being created, like Setup's own Back button. */
export function useHoldBack(hold: boolean) {
  useEffect(() => hold ? guardNavigation((_next, _current, back) => !back) : undefined, [hold]);
}
