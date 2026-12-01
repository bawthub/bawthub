/**
 * Frame engine for the Chat Timeline rail (TASK-971) — plain DOM, no React.
 *
 * Owns the per-frame state (focus, engagement spring, warped positions) and
 * writes transforms/opacity directly onto registered elements. React only
 * hears about two coarse changes via callbacks: which mark is active, and
 * whether the rail is engaged. Pointer movement therefore never re-renders.
 *
 * Engagement eases on a critically damped spring; with reduced motion it
 * snaps, but the magnified layout itself is kept.
 */

import { DEFAULT_FISHEYE, falloff, fisheyeWarp, markScale, nearestIndex, placeLabels } from "./fisheye";
import { baseMarkPositions, isFocusableMark, type TimelineMark } from "./timelineMarks";

const RAIL_PAD = 6;
const PEAK_MARK_SCALE = 2.4;
/** Label row height (text-body line + padding), so neighbouring labels never overlap. */
const LABEL_MIN_GAP = 24;
export const LABEL_POOL_SIZE = 14;
const SPRING_K = 260;
const SPRING_C = 2 * Math.sqrt(SPRING_K);

export interface AnimatorCallbacks {
  onActiveChange: (index: number) => void;
  onEngagedChange: (engaged: boolean) => void;
}

export class TimelineAnimator {
  private marks: readonly TimelineMark[] = [];
  private range: [number, number] | null = null;
  private reducedMotion = false;
  private rail: HTMLElement | null = null;
  private length = 0;
  private base: number[] = [];
  private warped: number[] = [];
  private focus = 0;
  private strength = 0;
  private velocity = 0;
  private target = 0;
  private raf = 0;
  private last = 0;
  /** Drawing focus — outlives release so labels fade with the exit spring. */
  private active = -1;
  /** Last value reported to React. */
  private reportedActive = -1;

  readonly markEls: (HTMLElement | null)[] = [];
  readonly sectionEls: (HTMLElement | null)[] = [];
  readonly labelEls: (HTMLElement | null)[] = [];
  here: HTMLElement | null = null;

  constructor(private readonly callbacks: AnimatorCallbacks) {}

  setInputs(marks: readonly TimelineMark[], range: [number, number] | null, reducedMotion: boolean): void {
    this.marks = marks;
    this.range = range;
    this.reducedMotion = reducedMotion;
    this.base = baseMarkPositions(marks, this.length, RAIL_PAD);
    if (this.active >= marks.length) this.setActive(-1);
    this.schedule();
  }

  /** Track the rail element's height; returns a cleanup. */
  observeRail(rail: HTMLElement): () => void {
    this.rail = rail;
    const observer = new ResizeObserver(() => {
      this.length = rail.clientHeight;
      this.base = baseMarkPositions(this.marks, this.length, RAIL_PAD);
      this.schedule();
    });
    observer.observe(rail);
    return () => {
      observer.disconnect();
      if (this.rail === rail) this.rail = null;
    };
  }

  pointAt(clientY: number): void {
    if (!this.rail || this.length <= 0) return;
    this.focus = Math.min(Math.max(clientY - this.rail.getBoundingClientRect().top, 0), this.length);
    // The focus is a fixed point of the warp, so the mark nearest the pointer
    // in BASE space is exactly the one drawn under it.
    this.setActive(nearestIndex(this.base, this.focus, (i) => isFocusableMark(this.marks[i])));
    this.engage(true);
  }

  focusMark(index: number): void {
    if (index < 0 || index >= this.base.length) return;
    this.focus = this.base[index];
    this.setActive(index);
    this.engage(true);
  }

  release(): void {
    this.report(-1);
    this.engage(false);
  }

  markY(index: number): number {
    return this.warped[index] ?? this.base[index] ?? 0;
  }

  dispose(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private setActive(index: number): void {
    this.active = index;
    this.report(index);
  }

  private report(index: number): void {
    if (this.reportedActive === index) return;
    this.reportedActive = index;
    this.callbacks.onActiveChange(index);
  }

  private engage(on: boolean): void {
    const target = on ? 1 : 0;
    if (this.target !== target) {
      this.target = target;
      this.callbacks.onEngagedChange(on);
    }
    this.schedule();
  }

  private schedule(): void {
    if (!this.raf && typeof requestAnimationFrame === "function") this.raf = requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number): void => {
    this.raf = 0;
    const dt = Math.min(0.05, this.last ? (now - this.last) / 1000 : 1 / 60);
    this.last = now;
    if (this.reducedMotion) {
      this.strength = this.target;
      this.velocity = 0;
    } else {
      this.velocity += (SPRING_K * (this.target - this.strength) - SPRING_C * this.velocity) * dt;
      this.strength = Math.min(1, Math.max(0, this.strength + this.velocity * dt));
    }
    const settled = Math.abs(this.target - this.strength) < 0.002 && Math.abs(this.velocity) < 0.01;
    if (settled) {
      this.strength = this.target;
      this.velocity = 0;
      this.last = 0;
    }
    this.draw();
    if (!settled) this.raf = requestAnimationFrame(this.tick);
  };

  private draw(): void {
    const { radius } = DEFAULT_FISHEYE;
    const params = { magnification: 1 + (DEFAULT_FISHEYE.magnification - 1) * this.strength, radius };
    const near = (i: number) => falloff((this.base[i] ?? 0) - this.focus, radius);
    for (let i = 0; i < this.marks.length; i += 1) {
      const b = this.base[i] ?? 0;
      const y = fisheyeWarp(b, this.focus, this.length, params);
      this.warped[i] = y;
      const el = this.markEls[i];
      if (el) {
        const scale = markScale(b, this.focus, radius, PEAK_MARK_SCALE, this.strength);
        el.style.transform = `translate3d(0, ${y}px, 0) translateY(-50%) scale(${scale})`;
      }
      const section = this.sectionEls[i];
      if (section) {
        // Section landmarks are always faintly present, and yield to the
        // magnified labels near the focus.
        const yieldTo = Math.min(1, falloff(b - this.focus, radius * 1.4) * 3) * this.strength;
        section.style.transform = `translate3d(0, ${y}px, 0) translateY(-50%)`;
        section.style.opacity = String(0.45 * (1 - yieldTo));
      }
    }
    this.drawLabels(near);
    this.drawHere();
  }

  private drawLabels(near: (i: number) => number): void {
    const placed = this.strength > 0.04
      ? placeLabels(this.warped, this.active, LABEL_MIN_GAP, LABEL_POOL_SIZE, (i) => near(i) > 0.05)
      : [];
    for (let p = 0; p < this.labelEls.length; p += 1) {
      const el = this.labelEls[p];
      if (!el) continue;
      const i = placed[p];
      const mark = i === undefined ? undefined : this.marks[i];
      if (i === undefined || !mark) {
        el.style.opacity = "0";
        continue;
      }
      if (el.dataset.markKey !== mark.key) {
        el.dataset.markKey = mark.key;
        el.textContent = mark.label;
      }
      const focused = i === this.active;
      el.dataset.focus = focused ? "true" : "false";
      el.style.opacity = String(this.strength * (focused ? 1 : 0.6 + 0.3 * near(i)));
      el.style.transform = `translate3d(0, ${this.warped[i]}px, 0) translateY(-50%)`;
    }
  }

  private drawHere(): void {
    const here = this.here;
    if (!here) return;
    const range = this.range;
    const from = range ? this.warped[range[0]] : undefined;
    const to = range ? this.warped[range[1]] : undefined;
    if (from === undefined || to === undefined) {
      here.style.opacity = "0";
      return;
    }
    here.style.opacity = "1";
    here.style.transform = `translate3d(0, ${from - 3}px, 0) scaleY(${Math.max(6, to - from + 6)})`;
  }
}
