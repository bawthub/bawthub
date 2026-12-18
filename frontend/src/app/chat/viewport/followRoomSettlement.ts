/** Follow-room timing only: never owns DOM geometry or writes scrollTop.
 * The scroll controller applies each returned room size before its bottom pin.
 */
export const FOLLOW_ROOM_QUIET_MS = 1500;
const GRAVITY_PX_PER_SECOND_SQUARED = 420;
const MAX_FRAME_MS = 32;

export interface SettlementScheduler {
  now(): number;
  reducedMotion(): boolean;
  timeout(callback: () => void, delay: number): number;
  clearTimeout(id: number): void;
  frame(callback: () => void): number;
  cancelFrame(id: number): void;
}

const browserScheduler: SettlementScheduler = {
  now: () => performance.now(),
  reducedMotion: () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  timeout: (callback, delay) => window.setTimeout(callback, delay),
  clearTimeout: (id) => window.clearTimeout(id),
  frame: (callback) => window.requestAnimationFrame(callback),
  cancelFrame: (id) => window.cancelAnimationFrame(id),
};

/** Gravity-like descent: start at rest and accelerate all the way to the floor,
 * without easing out, overshooting or bouncing. A fresh tool or newly reserved
 * room stops the descent for another quiet beat.
 * Only one wake is queued, and none remain once room is gone. A frame always
 * re-enters the existing scroll controller, including its gesture/mode guards.
 */
export class FollowRoomSettlement {
  private quietUntil = 0;
  private lastTime: number | null = null;
  private lastRoom = 0;
  private velocity = 0;
  private cancelWake: (() => void) | null = null;
  private generation = 0;

  constructor(private readonly scheduler: SettlementScheduler = browserScheduler) {}

  cancel = (): void => {
    this.clearWake();
    this.lastTime = null;
    this.lastRoom = 0;
    this.velocity = 0;
  };

  advance(room: number, toolActivity: boolean, correct: () => void, animate = true): number {
    if (room <= 0) { this.cancel(); return 0; }
    // TASK-2572: Off means nothing on screen moves. Keep the freed room as
    // bottom space (later growth drains it) instead of dropping it at once.
    if (!animate) { this.cancel(); return room; }
    const now = this.scheduler.now();
    if (this.lastTime === null || toolActivity || room > this.lastRoom + 0.5) {
      this.quietUntil = now + FOLLOW_ROOM_QUIET_MS;
      this.velocity = 0;
    }
    const dt = Math.min(MAX_FRAME_MS, Math.max(0, now - Math.max(this.lastTime ?? now, this.quietUntil)));
    this.lastTime = now;
    if (now >= this.quietUntil) {
      if (this.scheduler.reducedMotion()) room = 0;
      else {
        const seconds = dt / 1000;
        const drop = this.velocity * seconds + 0.5 * GRAVITY_PX_PER_SECOND_SQUARED * seconds * seconds;
        this.velocity += GRAVITY_PX_PER_SECOND_SQUARED * seconds;
        room = Math.max(0, room - drop);
        if (room < 0.5) room = 0;
      }
    }
    this.lastRoom = room;
    if (!room) this.cancel();
    else this.queue(correct, Math.max(0, this.quietUntil - now));
    return room;
  }

  private clearWake(): void {
    this.generation++;
    this.cancelWake?.();
    this.cancelWake = null;
  }

  private queue(correct: () => void, delay: number): void {
    this.clearWake();
    const generation = this.generation;
    const wake = () => {
      if (generation !== this.generation) return;
      this.cancelWake = null;
      correct();
    };
    const id = delay > 0 ? this.scheduler.timeout(wake, delay) : this.scheduler.frame(wake);
    this.cancelWake = () => delay > 0 ? this.scheduler.clearTimeout(id) : this.scheduler.cancelFrame(id);
  }
}
