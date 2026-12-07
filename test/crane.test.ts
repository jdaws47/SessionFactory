import { describe, expect, it } from 'vitest';
import { Crane } from '../web/crane';
import type { Point } from '../web/layout';

function world(start: Point) {
  const crates = new Map<string, Point>([['c', { ...start }]]);
  const finished: string[] = [];
  return {
    crates,
    finished,
    api: {
      get: (id: string) => crates.get(id),
      move: (id: string, p: Point) => crates.set(id, { ...p }),
      done: (id: string) => finished.push(id),
      free: (at: Point, except: string) => ![...crates.entries()].some(([id, p]) => id !== except && Math.abs(p.x - at.x) < 50 && Math.abs(p.y - at.y) < 30),
    },
  };
}

const HOME = { x: 500, y: 0 };
const DT = 1 / 60;

function run(crane: Crane, api: ReturnType<typeof world>['api'], seconds: number, each?: () => void): void {
  for (let t = 0; t < seconds; t += DT) {
    crane.update(DT, api);
    each?.();
  }
}

describe('storage crane', () => {
  it('leaves the crate where it is until the crane has come over and grabbed it', () => {
    const w = world({ x: 100, y: 0 });
    const crane = new Crane(HOME);
    crane.request('c', { x: 100, y: 200 });
    run(crane, w.api, 3);
    expect(w.crates.get('c')).toEqual({ x: 100, y: 0 });
    expect(crane.holding).toBeNull();
  });

  it('moves one axis at a time, carries the crate, sets it down, and parks at home', () => {
    const w = world({ x: 100, y: 0 });
    const crane = new Crane(HOME);
    crane.request('c', { x: 300, y: 200 });
    let prev = { ...crane.pos };
    let diagonal = false;
    run(crane, w.api, 40, () => {
      if (crane.pos.x !== prev.x && crane.pos.y !== prev.y) diagonal = true;
      prev = { ...crane.pos };
    });
    expect(diagonal).toBe(false);
    expect(w.crates.get('c')).toEqual({ x: 300, y: 200 });
    expect(w.finished).toEqual(['c']);
    expect(crane.pos).toEqual(HOME);
    expect(crane.busy).toBe(false);
  });

  it('moves the bridge first when empty, and the trolley first when carrying', () => {
    const w = world({ x: 100, y: 300 });
    const crane = new Crane(HOME);
    crane.request('c', { x: 400, y: 100 });
    const moves: string[] = [];
    let prev = { ...crane.pos };
    let carrying = false;
    run(crane, w.api, 40, () => {
      const axis = crane.pos.x !== prev.x ? 'x' : crane.pos.y !== prev.y ? 'y' : '';
      if (axis) {
        const tag = `${crane.holding ? 'loaded' : 'empty'}:${axis}`;
        if (moves[moves.length - 1] !== tag) moves.push(tag);
      }
      if (crane.holding) carrying = true;
      prev = { ...crane.pos };
    });
    expect(carrying).toBe(true);
    expect(moves.slice(0, 2)).toEqual(['empty:y', 'empty:x']);
    expect(moves.slice(2, 4)).toEqual(['loaded:x', 'loaded:y']);
  });

  it('lifts the crate while carrying it and sets it down before letting go', () => {
    const w = world({ x: 100, y: 0 });
    const crane = new Crane(HOME);
    crane.request('c', { x: 300, y: 200 });
    let maxLift = 0;
    let liftAtRelease = -1;
    run(crane, w.api, 40, () => {
      maxLift = Math.max(maxLift, crane.lift);
      if (w.finished.length && liftAtRelease < 0) liftAtRelease = crane.lift;
    });
    expect(maxLift).toBe(1);
    expect(liftAtRelease).toBe(0);
  });

  it('feels heavy: a short hop still takes a few seconds', () => {
    const w = world({ x: 480, y: 0 });
    const crane = new Crane(HOME);
    crane.request('c', { x: 480, y: 80 });
    let elapsed = 0;
    while (!w.finished.length && elapsed < 60) {
      crane.update(DT, w.api);
      elapsed += DT;
    }
    expect(elapsed).toBeGreaterThan(2);
  });

  it('collects a crate waiting on a spot before setting another crate down there', () => {
    const w = world({ x: 300, y: 200 });
    w.crates.set('waiting', { x: 100, y: 0 });
    const crane = new Crane(HOME);
    crane.request('c', { x: 100, y: 0 });
    crane.request('waiting', { x: 400, y: 200 });
    run(crane, w.api, 90);
    expect(w.finished).toEqual(['waiting', 'c']);
    expect(w.crates.get('c')).toEqual({ x: 100, y: 0 });
  });

  it('with weight, gets up to speed and brakes to a stop rather than starting and stopping dead', () => {
    const w = world({ x: 500, y: 600 });
    const crane = new Crane(HOME, { speed: 150, accel: 100 });
    crane.request('c', { x: 500, y: 0 });
    const steps: number[] = [];
    let prev = { ...crane.pos };
    run(crane, w.api, 20, () => {
      if (!crane.holding) steps.push(Math.hypot(crane.pos.x - prev.x, crane.pos.y - prev.y));
      prev = { ...crane.pos };
    });
    // The empty run out to the crate: the first and last strides are short, the middle ones at full speed.
    const moving = steps.slice(steps.findIndex((d) => d > 0), steps.findIndex((d, i) => i > 0 && d === 0 && steps[i - 1] > 0));
    const full = 150 * DT;
    expect(moving[0]).toBeLessThan(full / 4);
    expect(moving[moving.length - 1]).toBeLessThan(full / 4);
    expect(Math.max(...moving)).toBeCloseTo(full, 5);
  });

  it('works through queued jobs one at a time', () => {
    const w = world({ x: 100, y: 0 });
    w.crates.set('d', { x: 200, y: 0 });
    const crane = new Crane(HOME);
    crane.request('c', { x: 100, y: 100 });
    crane.request('d', { x: 200, y: 100 });
    crane.request('c', { x: 100, y: 100 });
    run(crane, w.api, 90);
    expect(w.finished).toEqual(['c', 'd']);
  });
});

describe('catching', () => {
  it('waits lowered at the pickup point until the crate is ready, then grabs it there and carries it on', () => {
    const w = world({ x: 900, y: 900 });
    let ready = false;
    const api = { ...w.api, ready: () => ready };
    const crane = new Crane(HOME);
    crane.request('c', { x: 300, y: 200 }, { from: { x: 100, y: 0 } });
    run(crane, api, 10);
    expect(crane.pos).toEqual({ x: 100, y: 0 });
    expect(crane.waitingFor).toBe('c');
    expect(crane.holding).toBeNull();
    // The crate turns up where the crane is waiting.
    w.crates.set('c', { x: 100, y: 0 });
    ready = true;
    run(crane, api, 1);
    expect(crane.holding).toBe('c');
    expect(crane.waitingFor).toBeNull();
    run(crane, api, 20);
    expect(w.crates.get('c')).toEqual({ x: 300, y: 200 });
    expect(w.finished).toEqual(['c']);
  });
});

describe('letting go', () => {
  it('hovers over the drop point with the crate until it may let go', () => {
    const w = world({ x: 100, y: 0 });
    let may = false;
    const api = { ...w.api, letGo: () => may };
    const crane = new Crane(HOME);
    crane.request('c', { x: 300, y: 200 });
    run(crane, api, 20);
    expect(crane.holding).toBe('c');
    expect(crane.pos).toEqual({ x: 300, y: 200 });
    may = true;
    run(crane, api, 5);
    expect(crane.holding).toBeNull();
    expect(w.finished).toEqual(['c']);
  });
});

describe('jib crane', () => {
  const POST = { x: 300, y: 100 };
  const JIB_HOME = { x: 300, y: 180 };
  const polar = (p: Point) => ({ r: Math.hypot(p.x - POST.x, p.y - POST.y), a: Math.atan2(p.y - POST.y, p.x - POST.x) });

  it('swings round its post to a crate on the far side and never passes through the post', () => {
    const w = world({ x: 300, y: 20 });
    const crane = new Crane(JIB_HOME, { pivot: POST });
    crane.request('c', { x: 380, y: 100 });
    let closest = Infinity;
    run(crane, w.api, 60, () => {
      closest = Math.min(closest, polar(crane.pos).r);
    });
    expect(w.finished).toEqual(['c']);
    expect(w.crates.get('c')).toEqual({ x: 380, y: 100 });
    expect(crane.pos).toEqual(JIB_HOME);
    expect(closest).toBeGreaterThan(79.9);
  });

  it('swings the arm or runs the trolley, never both at once, and swings with the trolley in as close as the move goes', () => {
    // Out from home (80 from the post) to the crate (100): swing, then run out. In to the drop (60): run in, then swing.
    const w = world({ x: 200, y: 100 });
    const crane = new Crane(JIB_HOME, { pivot: POST });
    crane.request('c', { x: 300, y: 40 });
    const moves: string[] = [];
    let both = false;
    let prev = polar(crane.pos);
    run(crane, w.api, 60, () => {
      const now = polar(crane.pos);
      const swung = Math.abs(Math.atan2(Math.sin(now.a - prev.a), Math.cos(now.a - prev.a))) > 1e-6;
      const ran = Math.abs(now.r - prev.r) > 1e-6;
      if (swung && ran) both = true;
      const axis = swung ? 'swing' : ran ? 'trolley' : '';
      if (axis) {
        const tag = `${crane.holding ? 'loaded' : 'empty'}:${axis}`;
        if (moves[moves.length - 1] !== tag) moves.push(tag);
      }
      prev = now;
    });
    expect(both).toBe(false);
    expect(moves.slice(0, 2)).toEqual(['empty:swing', 'empty:trolley']);
    expect(moves.slice(2, 4)).toEqual(['loaded:trolley', 'loaded:swing']);
    // Back out to home (80): swing, then run out.
    expect(moves.slice(4, 6)).toEqual(['empty:swing', 'empty:trolley']);
    expect(w.crates.get('c')).toEqual({ x: 300, y: 40 });
  });
});
