import type { Point } from './layout';

type Phase = 'idle' | 'settle' | 'travel' | 'lower' | 'grab' | 'lift' | 'carry' | 'drop' | 'release' | 'raise' | 'return';

export interface CraneCrates {
  /** Where the crate is now, or undefined if it no longer exists. */
  get(id: string): Point | undefined;
  move(id: string, to: Point): void;
  /** The crane has set the crate down at the requested point. */
  done(id: string): void;
  /** Whether nothing but `except` sits at this point. */
  free(at: Point, except: string): boolean;
  /** Whether a crate the crane is waiting to catch (see Crane.request's `from`) has arrived. Always, without it. */
  ready?(id: string): boolean;
  /** Whether the crane may let go of the crate it holds yet. Always, without it. */
  letGo?(id: string): boolean;
}

interface Job {
  id: string;
  to: Point;
  /** Where to pick it up, if not where it is now: the crane waits there, lowered, until it is ready. */
  from?: Point;
}

export interface CraneOptions {
  /** How fast the hook travels, px/s. */
  speed?: number;
  /** How quickly it gets up to speed and brakes, px/s². Without it, it starts and stops dead. */
  accel?: number;
  /** Seconds it pauses between moves. */
  pause?: number;
  /** Seconds to lower or raise the claw. */
  clawSeconds?: number;
  /**
   * A jib crane's post. Its hook moves round the post (the arm swings) and along the arm (the trolley runs in or
   * out), one at a time, so it orbits the post and never passes through it. Without one, it is a bridge crane.
   */
  pivot?: Point;
}

/**
 * Overhead crane. Deliberately clunky: it moves one axis at a time (a track crane: along its track, then
 * the lift out along its arm; a jib crane: the arm round its post, then the trolley along the arm), pauses between moves,
 * and lowers, grabs and raises its claw at every pick and drop. It works through jobs one at a time and parks at
 * home when idle.
 */
export class Crane {
  pos: Point;
  /** 0 = claw raised, 1 = fully lowered. */
  claw = 0;
  holding: string | null = null;
  private queue: Job[] = [];
  private job: Job | null = null;
  private phase: Phase = 'idle';
  private timer = 0;
  private axis: Axis = 'y';
  private target: Point;
  private readonly speed: number;
  private readonly accel: number;
  /** Speed along the current move, px/s. */
  private vel = 0;
  private readonly pause: number;
  private readonly clawSeconds: number;
  readonly pivot?: Point;

  constructor(
    readonly home: Point,
    { speed = 110, accel = Infinity, pause = 0.25, clawSeconds = 0.45, pivot }: CraneOptions = {},
  ) {
    this.speed = speed;
    this.accel = accel;
    this.pause = pause;
    this.clawSeconds = clawSeconds;
    this.pivot = pivot;
    this.pos = { ...home };
    this.target = { ...home };
  }

  /** How closed the spreader's clamps are: 0 open, 1 gripping. */
  get grip(): number {
    return this.holding ? 1 : this.claw;
  }

  /** How high the held crate is: 0 resting, 1 fully lifted. */
  get lift(): number {
    return this.holding ? 1 - this.claw : 0;
  }

  get busy(): boolean {
    return this.phase !== 'idle';
  }

  /** Queues a move to `to`. With `from`, it picks the crate up there, catching it when it arrives. */
  request(id: string, to: Point, { from }: { from?: Point } = {}): void {
    if (this.job?.id === id || this.queue.some((j) => j.id === id)) return;
    this.queue.push({ id, to: { x: to.x, y: to.y }, from: from && { x: from.x, y: from.y } });
  }

  /** Whether it has a job for this crate (queued, under way or holding it). */
  has(id: string): boolean {
    return this.job?.id === id || this.queue.some((j) => j.id === id);
  }

  /** The crate it is on its way to pick up (not yet holding it). */
  get collecting(): string | null {
    return this.job && !this.holding ? this.job.id : null;
  }

  /** The crate it is waiting for, lowered at its pickup point, until the crate is ready to grab. */
  get waitingFor(): string | null {
    return this.phase === 'grab' && !this.holding ? this.job!.id : null;
  }

  /**
   * Withdraws a crate's request, as long as the crane has not picked it up yet. Returns false if it is
   * already holding (or setting down) that crate.
   */
  cancel(id: string): boolean {
    if (this.holding === id) return false;
    this.queue = this.queue.filter((j) => j.id !== id);
    if (this.job?.id === id) {
      if (this.phase !== 'settle' && this.phase !== 'travel' && this.phase !== 'lower' && this.phase !== 'grab') return false;
      this.job = null;
      this.claw = 0;
      this.timer = 0;
      this.goHome();
    }
    return true;
  }

  update(dt: number, crates: CraneCrates): void {
    if (this.timer > 0) {
      this.timer -= dt;
      return;
    }
    if (this.job && !crates.get(this.job.id) && !this.holding) {
      this.job = null;
      this.goHome();
    }
    switch (this.phase) {
      case 'idle':
        if (this.queue.length) this.startNext(crates);
        break;
      case 'settle': {
        const at = this.job && (this.job.from ?? crates.get(this.job.id));
        if (!at) return this.goHome();
        this.headFor(at, 'travel');
        break;
      }
      case 'travel':
        if (this.step(dt)) this.phase = 'lower';
        break;
      case 'lower':
        if (this.moveClaw(dt, 1)) {
          this.phase = 'grab';
          this.timer = this.pause * 0.6;
        }
        break;
      case 'grab':
        if (this.job!.from && crates.ready && !crates.ready(this.job!.id)) break;
        this.holding = this.job!.id;
        this.phase = 'lift';
        break;
      case 'lift':
        if (this.moveClaw(dt, 0)) this.headFor(this.job!.to, 'carry');
        break;
      case 'carry':
        if (this.step(dt)) this.phase = 'drop';
        if (this.holding) crates.move(this.holding, this.pos);
        break;
      case 'drop':
        // Never set a crate down on top of another, or let go before it may: hover until it can.
        if (this.claw === 0 && (!crates.free(this.job!.to, this.job!.id) || (crates.letGo && !crates.letGo(this.job!.id)))) {
          this.timer = this.pause;
          break;
        }
        if (this.moveClaw(dt, 1)) {
          crates.move(this.job!.id, this.job!.to);
          this.phase = 'release';
          this.timer = this.pause * 0.6;
        }
        break;
      case 'release':
        crates.done(this.job!.id);
        this.holding = null;
        this.job = null;
        this.phase = 'raise';
        break;
      case 'raise':
        if (this.moveClaw(dt, 0)) {
          if (this.queue.length) this.startNext(crates);
          else this.goHome();
        }
        break;
      case 'return':
        if (this.step(dt)) this.phase = 'idle';
        break;
    }
  }

  /**
   * Takes the oldest job whose set-down spot is free, so a crate waiting on the spot is collected first. With none
   * free it stays put: picking a crate up with nowhere to put it down could only end in hovering over the spot.
   */
  private startNext(crates: CraneCrates): void {
    const ready = this.queue.findIndex((j) => crates.free(j.to, j.id));
    if (ready < 0) {
      if (this.phase === 'raise') this.goHome();
      return;
    }
    this.job = this.queue.splice(ready, 1)[0];
    this.phase = 'settle';
    this.timer = this.pause;
  }

  private goHome(): void {
    this.holding = null;
    this.headFor(this.home, 'return');
  }

  /**
   * A bridge crane: empty, the bridge moves first and the trolley second; loaded, the trolley moves first and the
   * bridge last, so a hanging load isn't swung along with the heavy bridge until it is lined up. A jib crane swings
   * with the trolley in as close to the post as the move takes it: heading in, the trolley runs in first and the arm
   * swings after; heading out, the arm swings first and the trolley runs out after.
   */
  private headFor(target: Point, phase: Phase): void {
    this.target = { x: target.x, y: target.y };
    this.vel = 0;
    if (this.pivot) {
      const from = Math.hypot(this.pos.x - this.pivot.x, this.pos.y - this.pivot.y);
      const to = Math.hypot(target.x - this.pivot.x, target.y - this.pivot.y);
      this.axis = to < from ? 'reach' : 'turn';
    } else this.axis = phase === 'carry' ? 'x' : 'y';
    this.phase = phase;
  }

  private moveClaw(dt: number, to: 0 | 1): boolean {
    const delta = dt / this.clawSeconds;
    this.claw = to ? Math.min(1, this.claw + delta) : Math.max(0, this.claw - delta);
    return this.claw === to;
  }

  /** Moves along one axis at a time, pausing when switching. Returns true on arrival. */
  private step(dt: number): boolean {
    if (this.pivot) return this.orbit(dt, this.pivot);
    const key = this.axis as 'x' | 'y';
    const gap = this.target[key] - this.pos[key];
    const move = this.stride(dt, Math.abs(gap));
    if (Math.abs(gap) > move) {
      this.pos = { ...this.pos, [key]: this.pos[key] + Math.sign(gap) * move };
      return false;
    }
    this.vel = 0;
    this.pos = { ...this.pos, [key]: this.target[key] };
    const other = key === 'y' ? 'x' : 'y';
    if (this.pos[other] !== this.target[other]) {
      this.axis = other;
      this.timer = this.pause;
      return false;
    }
    return true;
  }

  /**
   * How far it goes this frame with `left` px to go: speeding up towards full speed, and braking in time to stop at
   * the end.
   */
  private stride(dt: number, left: number): number {
    if (this.accel === Infinity) return this.speed * dt;
    this.vel = Math.min(this.speed, this.vel + this.accel * dt, Math.sqrt(2 * this.accel * left));
    return this.vel * dt;
  }

  /**
   * A jib crane's move: it swings round the post (the hook keeps its distance and travels at its usual speed) or runs
   * the trolley straight in or out along the arm, one at a time, pausing when switching. Returns true on arrival.
   */
  private orbit(dt: number, post: Point): boolean {
    const polar = (p: Point) => ({ r: Math.hypot(p.x - post.x, p.y - post.y), a: Math.atan2(p.y - post.y, p.x - post.x) });
    const now = polar(this.pos);
    const to = polar(this.target);
    const turn = Math.atan2(Math.sin(to.a - now.a), Math.cos(to.a - now.a));
    const reach = to.r - now.r;
    const at = (r: number, a: number) => ({ x: post.x + r * Math.cos(a), y: post.y + r * Math.sin(a) });
    if (this.axis === 'turn' && Math.abs(turn) > ARRIVED / Math.max(now.r, 1)) {
      const move = this.stride(dt, Math.abs(turn) * now.r);
      this.pos = at(now.r, now.a + Math.sign(turn) * Math.min(Math.abs(turn), move / Math.max(now.r, 1)));
      return false;
    }
    if (this.axis === 'reach' && Math.abs(reach) > ARRIVED) {
      this.pos = at(now.r + Math.sign(reach) * Math.min(Math.abs(reach), this.stride(dt, Math.abs(reach))), now.a);
      return false;
    }
    this.vel = 0;
    const left = this.axis === 'turn' ? Math.abs(reach) > ARRIVED : Math.abs(turn) > ARRIVED / Math.max(now.r, 1);
    if (left) {
      this.axis = this.axis === 'turn' ? 'reach' : 'turn';
      this.timer = this.pause;
      return false;
    }
    this.pos = { ...this.target };
    return true;
  }
}

type Axis = 'x' | 'y' | 'turn' | 'reach';
/** Close enough to count as there, px. */
const ARRIVED = 0.01;
