/** Critically damped spring toward `target` (0 by default), also driven by impulses. */
export class Spring {
  x = 0;
  v = 0;
  constructor(private readonly k: number) {}
  kick(v: number): void { this.v += v; }
  /** `w` is the rate for this step; position and speed carry over when it changes. */
  step(dt: number, target = 0, w = this.k): number {
    // Exact critically damped solution: stable at any frame time. (A plain
    // Euler step blows up once k*dt nears 1, e.g. at 10 fps, and the growing
    // nod spun the head round.)
    const e = Math.exp(-w * dt);
    const off = this.x - target;
    const c = this.v + w * off;
    this.v = (this.v - w * c * dt) * e;
    this.x = target + (off + c * dt) * e;
    return this.x;
  }
}
