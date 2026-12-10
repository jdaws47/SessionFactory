import { describe, expect, it, vi } from 'vitest';
import { LOOP, NET } from '../web/belts';
import { sectionKey } from '../web/paint';
import { HOPPER_FALL, Scene, type Sprite } from '../web/scene';
import { CRATE_H, CRATE_W } from '../web/layout';
import { SPOTS, WAREHOUSE_X } from '../web/warehouse';
import { Tube, TUBE } from '../web/tube';
import type { CrateView } from '../src/shared/types';
import { crate, runFloor } from './floor';
import { serve } from './helpers';


const sprite = (scene: Scene, id: string) => scene.inspect().sprites.get(id)!;
const route = (s: Sprite) => [...s.path, ...(s.next?.path ?? [])];
const usesDockBelt = (s: Sprite) => route(s).some((p) => p.track === NET.dock.track);
const spotX = (slot: number) => NET.dock.slots[slot].pos.x;

function step(scene: Scene, seconds: number, until?: () => boolean): void {
  for (let t = 0; t < seconds; t += 1 / 60) {
    scene.update(1 / 60);
    if (until?.()) return;
  }
}

describe('belt sections', () => {
  it('every section of the main loop runs, all together, while the rest of an idle floor stands still', () => {
    const scene = new Scene();
    step(scene, 1);
    const offsets = scene.inspect().beltOffset;
    const keys = LOOP.sections().map((_, i) => sectionKey(LOOP, i));
    expect(keys.length).toBeGreaterThan(1);
    expect([...offsets.keys()].sort()).toEqual([...keys].sort());
    const first = offsets.get(keys[0])!;
    expect(first).toBeGreaterThan(0);
    for (const k of keys) expect(offsets.get(k)).toBeCloseTo(first, 6);
  });
});

describe('a crate held up for good', () => {
  it('is reported once, with the crate it waits on, rather than freezing silently', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const scene = new Scene();
      serve(scene, [crate('A', 'dock', 100), crate('B', 'dock', 200)], 1000);
      step(scene, 20);
      // Force a standoff the floor never makes on its own: B is sent on up the entrance, through A, which never moves.
      const b = sprite(scene, 'B');
      const belt = NET.dock.track;
      b.path = belt.between(belt.project(b), belt.total).map((p) => ({ ...p, track: belt }));
      b.currentTo = { zone: 'working', slot: 0 };
      step(scene, 50);
      expect(warn).not.toHaveBeenCalled();
      step(scene, 80);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('waited 60s on A (A)');
    } finally {
      warn.mockRestore();
    }
  });
});

describe('the hopper', () => {
  it('a new crate falls in and holds still under the hopper before riding off down the intake belt', () => {
    const scene = new Scene();
    const old = crate('A', 'dock', 100);
    serve(scene, [old], 1000);
    serve(scene, [old, crate('N', 'intake', 1100)], 1100);
    const start = { ...sprite(scene, 'N') };
    step(scene, HOPPER_FALL - 0.1);
    expect(sprite(scene, 'N')).toMatchObject({ x: start.x, y: start.y });
    expect(scene.view().crates.find((c) => c.id === 'N')!.falling).toBeGreaterThan(0);
    step(scene, 0.5);
    expect(sprite(scene, 'N').y).toBeGreaterThan(start.y);
    expect(scene.view().crates.find((c) => c.id === 'N')!.falling).toBe(0);
  });
});

describe('leaving the dock', () => {
  it('a crate resumed before it reaches the dock turns back on the loop', () => {
    const scene = new Scene();
    const a = crate('A', 'dock', 100);
    let x = crate('X', 'working', 200);
    serve(scene, [a, x], 1000);
    x = { ...x, zone: 'dock', zoneSince: 300 };
    serve(scene, [a, x], 1100);
    step(scene, 0.5);
    expect(usesDockBelt(sprite(scene, 'X'))).toBe(true);
    x = { ...x, zone: 'working', zoneSince: 400 };
    serve(scene, [a, x], 1200);
    expect(usesDockBelt(sprite(scene, 'X'))).toBe(false);
  });

  it('a leaving crate goes down its own spot\'s chute, front or further back, and the rest only ever move up', () => {
    const scene = new Scene();
    let crates = [crate('A', 'dock', 100), crate('B', 'dock', 200), crate('C', 'dock', 300), crate('D', 'dock', 400)];
    serve(scene, crates, 1000);
    const chutes = NET.dock.exit!.chutes;
    const watch = (seconds: number, staying: string[]) => {
      const before = new Map(staying.map((id) => [id, sprite(scene, id).x]));
      for (let t = 0; t < seconds; t += 1 / 60) {
        scene.update(1 / 60);
        // The queue runs right to left: moving up is moving left, never back.
        for (const id of staying) {
          expect(sprite(scene, id).x).toBeLessThanOrEqual(before.get(id)! + 0.001);
          before.set(id, sprite(scene, id).x);
        }
      }
    };
    crates = crates.map((c) => (c.id === 'B' ? { ...c, zone: 'working', zoneSince: 500 } : c));
    serve(scene, crates, 1100);
    expect(route(sprite(scene, 'B')).some((p) => p.track === chutes[1].track)).toBe(true);
    watch(40, ['A', 'C', 'D']);
    expect(sprite(scene, 'B').at.zone).toBe('working');
    expect(['A', 'C', 'D'].map((id) => sprite(scene, id).x)).toEqual([spotX(0), spotX(1), spotX(2)]);

    crates = crates.map((c) => (c.id === 'A' ? { ...c, zone: 'working', zoneSince: 600 } : c));
    serve(scene, crates, 1200);
    expect(route(sprite(scene, 'A')).some((p) => p.track === chutes[0].track)).toBe(true);
    watch(40, ['C', 'D']);
    expect(['C', 'D'].map((id) => sprite(scene, id).x)).toEqual([spotX(0), spotX(1)]);
  });

  it('a crate sent further back in the queue goes down its chute and comes round to the back', () => {
    const scene = new Scene();
    let crates = [crate('A', 'dock', 100), crate('B', 'dock', 200), crate('C', 'dock', 300)];
    serve(scene, crates, 1000);
    // A /clear puts A at the back of the queue.
    crates = crates.map((c) => (c.id === 'A' ? { ...c, zone: 'intake', zoneSince: 500 } : c));
    serve(scene, crates, 1100);
    expect(route(sprite(scene, 'A')).some((p) => p.track === NET.dock.exit!.chutes[0].track)).toBe(true);
    step(scene, 60, () => ['A', 'B', 'C'].every((id) => !sprite(scene, id).path.length && !sprite(scene, id).next));
    expect(['B', 'C', 'A'].map((id) => sprite(scene, id).x)).toEqual([spotX(0), spotX(1), spotX(2)]);
  });
});

describe('arriving at the dock', () => {
  it('crates resting between a crate and its spot, that belong behind it, step aside round the loop', () => {
    const scene = new Scene();
    // The crate in storage is told first, but has to wait for the yard's crane; the one in the assembler nearest the
    // hall's exit (the third: two others take the first two) is told next and gets to the dock first.
    let crates = [crate('w1', 'working', 1), crate('w2', 'working', 2), crate('near', 'working', 3), crate('far', 'storage', 4)];
    serve(scene, crates, 1000);
    step(scene, 3);
    const tell = (id: string, since: number) => (crates = crates.map((c) => (c.id === id ? { ...c, zone: 'dock' as const, zoneSince: since } : c)));
    serve(scene, tell('far', 10), 2000);
    serve(scene, tell('near', 11), 2001);
    let steppedAside = false;
    step(scene, 120, () => {
      steppedAside ||= NET.dock.exit!.chutes.some((c) => route(sprite(scene, 'near')).some((p) => p.track === c.track));
      return ['far', 'near'].every((id) => !sprite(scene, id).path.length && !sprite(scene, id).next);
    });
    expect(steppedAside).toBe(true);
    expect([sprite(scene, 'far').x, sprite(scene, 'near').x]).toEqual([spotX(0), spotX(1)]);
  });
});

describe('crates never drive through each other', () => {
  for (const seed of [7, 42, 1234]) {
    it(`chaotic floor (seed ${seed}): a change every second never gridlocks, crates keep apart and ride their belts, nothing ever jumps`, () => {
      // Crates stepping aside for one that arrived out of turn go round the loop (about 15s a lap), one after another
      // down a nine-spot dock: time to settle.
      const { stuck, worstJump, overlapFrames, worstPair, misplaced, offBelt, pileFault } = runFloor(seed, 12, 70, { seconds: 200 });
      expect(pileFault).toBeUndefined();
      expect(stuck).toEqual([]);
      expect(misplaced).toEqual([]);
      expect(overlapFrames, worstPair).toBe(0);
      expect(offBelt).toBeUndefined();
      expect(worstJump).toBeLessThan(6);
    }, 20_000);

    it(`realistic floor (seed ${seed}): 8 sessions, a change every 4s, crates keep apart`, () => {
      const { worstPair, stuck, overlapFrames, misplaced, offBelt, pileFault } = runFloor(seed, 8, 240);
      expect(pileFault).toBeUndefined();
      expect(stuck).toEqual([]);
      expect(misplaced).toEqual([]);
      expect(overlapFrames, worstPair).toBe(0);
      expect(offBelt).toBeUndefined();
    }, 20_000);
  }

  // Busy floors that once ended in a standoff: crane swaps at the freight station, a pile's bottom crate holding
  // cells it no longer needed, a crate kept in the dock queue while it lapped the main loop. The tube takes one crate
  // at a time, so a backlog of archiving and bringing back takes a while to clear once the changes stop (at 50s).
  for (const seed of [1, 22, 73]) {
    it(`busy floor with archiving (seed ${seed}): 16 sessions never gridlock or drive through each other`, () => {
      // The warehouse fills from its far end: the crane's first trips cross the whole floor.
      const { stuck, overlapFrames, worstPair, misplaced, offBelt, pileFault } = runFloor(seed, 16, 60, { archive: true, seconds: 300 });
      expect(pileFault).toBeUndefined();
      expect(stuck).toEqual([]);
      expect(misplaced).toEqual([]);
      expect(overlapFrames, worstPair).toBe(0);
      expect(offBelt).toBeUndefined();
    }, 30_000);
  }
});

describe('rerouting on the loop', () => {
  it('a crate heading for the dock that ends before passing storage turns off there instead of lapping', () => {
    const scene = new Scene();
    const c = crate('a', 'working', 1);
    serve(scene, [c], 1000);
    step(scene, 20);
    serve(scene, [{ ...c, zone: 'dock', zoneSince: 2 }], 2000);
    const ahead = (target: number) => (target - LOOP.project(sprite(scene, 'a')) + LOOP.total) % LOOP.total;
    step(scene, 60, () => sprite(scene, 'a').path[0]?.track === LOOP && ahead(NET.storage.entryLoopS) > 40 && ahead(NET.storage.entryLoopS) < ahead(NET.dock.entryLoopS));
    expect(sprite(scene, 'a').path[0]?.track).toBe(LOOP);
    const toStorage = ahead(NET.storage.entryLoopS);

    serve(scene, [{ ...c, zone: 'storage', zoneSince: 3 }], 3000);
    const s = sprite(scene, 'a');
    expect(usesDockBelt(s)).toBe(false);
    const pts = [{ x: s.x, y: s.y }, ...route(s)] as { x: number; y: number }[];
    const length = pts.slice(1).reduce((sum, p, i) => sum + Math.hypot(p.x - pts[i].x, p.y - pts[i].y), 0);
    expect(length).toBeLessThan(toStorage + 400);
  });
});

describe('cranes set crates down where they stay', () => {
  it('a crate lowered onto a pile never moves once it is down', () => {
    const scene = new Scene();
    const internals = scene.inspect();
    const cap = NET.storage.slots.length;
    const full = Array.from({ length: cap }, (_, i) => crate(`s${i}`, 'storage', i));
    const movers = ['A', 'B', 'C'].map((id, i) => crate(id, 'dock', 10 + i));
    serve(scene, [...full, ...movers], 1000);
    step(scene, 10);
    const drawn = new Map<string, { x: number; y: number; resting: boolean }>();
    let worst = 0;
    const watch = (seconds: number) => {
      for (let t = 0; t < seconds; t += 1 / 60) {
        scene.update(1 / 60);
        const held = [...Object.values(internals.cranes), internals.gantry].map((c) => c.holding);
        for (const [id, s] of internals.sprites) {
          // Once a crate has been set down (not on a belt, not on a crane, not in the tube), it must not move at all.
          const resting = !s.path.length && !s.next && !held.includes(id) && s.phase !== 'tube';
          const at = { ...(s.phase === 'yard' ? { x: s.x, y: s.y } : internals.pileOffset(s)), resting };
          const before = drawn.get(id);
          if (before?.resting && resting) worst = Math.max(worst, Math.hypot(at.x - before.x, at.y - before.y));
          drawn.set(id, at);
        }
      }
    };
    // Three crates pile up in storage one after another, then the top two are archived together.
    let now = movers;
    for (const [i, c] of movers.entries()) {
      now = now.map((m) => (m.id === c.id ? { ...m, zone: 'storage' as const, zoneSince: 100 + i } : m));
      serve(scene, [...full, ...now], 2000 + i);
      watch(40);
    }
    serve(scene, [...full, ...now.map((m, i) => (i > 0 ? { ...m, archived: true, archivedAt: 3000 + i } : m))], 3000);
    watch(90);
    expect([...internals.sprites.values()].filter((s) => s.phase === 'yard').length).toBe(2);
    expect(worst).toBeLessThan(0.5);
  });

  it('a crate is lowered onto a pile at the height it then stays at, and lifted off a belt from the belt', () => {
    const scene = new Scene();
    const full = Array.from({ length: NET.storage.slots.length }, (_, i) => crate(`s${i}`, 'storage', i));
    const a = crate('A', 'dock', 10);
    serve(scene, [...full, a], 1000);
    step(scene, 10);
    serve(scene, [...full, { ...a, zone: 'storage', zoneSince: 100 }], 2000);
    // Its height off the floor (in levels, plus the belt under it), as drawn: when grabbed, when the claw lets go, and resting.
    const height = () => {
      const v = scene.view().crates.find((c) => c.id === 'A')!;
      return { held: v.held, rest: v.level + (v.stands === 'belt' ? 0.5 : 0), lift: v.lift };
    };
    const seen: ReturnType<typeof height>[] = [];
    for (let t = 0; t < 40; t += 1 / 60) {
      scene.update(1 / 60);
      seen.push(height());
    }
    const grabbed = seen.find((h) => h.held)!;
    const letGo = seen.filter((h) => h.held).pop()!;
    const after = seen[seen.length - 1];
    expect(grabbed.rest).toBe(0.5);
    expect(after.held).toBe(false);
    expect(after.rest).toBe(1);
    expect(letGo.rest).toBe(after.rest);
  });
});

describe('layout bookkeeping', () => {
  it('a crate rerouted while riding into the dock and then archived does not keep the layout re-running', () => {
    const scene = new Scene();
    const a = crate('A', 'dock', 1);
    const x = crate('X', 'working', 2);
    serve(scene, [a, x], 1000);
    step(scene, 5);
    serve(scene, [a, { ...x, zone: 'dock', zoneSince: 3 }], 2000);
    step(scene, 20, () => sprite(scene, 'X').path[0]?.track === NET.dock.track);
    serve(scene, [a, { ...x, zone: 'working', zoneSince: 4 }], 3000);
    serve(scene, [a, { ...x, zone: 'working', zoneSince: 4, archived: true, archivedAt: 5 }], 4000);
    step(scene, 120);
    const relayout = vi.spyOn(scene as never as { relayout(): void }, 'relayout');
    step(scene, 2);
    expect(relayout).not.toHaveBeenCalled();
  });
});

describe('crates leaving mid-job', () => {
  const inside = (scene: Scene) => scene.inspect();

  it('a crate brought back while the freight crane carries it to the tube goes through and comes straight home', () => {
    const scene = new Scene();
    const a = crate('A', 'storage', 1);
    const b = crate('B', 'storage', 2);
    serve(scene, [a, b], 1000);
    step(scene, 3);
    serve(scene, [{ ...a, archived: true, archivedAt: 5 }, b], 2000);
    step(scene, 60, () => inside(scene).cranes.freight.holding === 'A');
    expect(inside(scene).cranes.freight.holding).toBe('A');
    serve(scene, [a, b], 3000);
    step(scene, 300, () => inside(scene).sprites.get('A')!.phase === 'floor' && !inside(scene).sprites.get('A')!.path.length);
    expect(inside(scene).sprites.get('A')).toMatchObject({ phase: 'floor', at: { zone: 'storage' } });
    // ...and the tube is free again for the next one.
    serve(scene, [a, { ...b, archived: true, archivedAt: 6 }], 4000);
    step(scene, 300, () => inside(scene).sprites.get('B')!.phase === 'yard');
    expect(inside(scene).sprites.get('B')!.phase).toBe('yard');
  });

  it('a crate brought back before the freight crane picks it up gives up the tube there and then', () => {
    const scene = new Scene();
    const a = crate('A', 'storage', 1);
    serve(scene, [a], 1000);
    step(scene, 3);
    serve(scene, [{ ...a, archived: true, archivedAt: 5 }], 2000);
    step(scene, 60, () => inside(scene).tube.trip?.id === 'A');
    expect(inside(scene).tube.trip).toMatchObject({ id: 'A', state: 'reserved' });
    expect(inside(scene).cranes.freight.holding).toBeNull();
    serve(scene, [a], 3000);
    expect(inside(scene).tube.trip).toBeNull();
    expect(inside(scene).gantryJobs.has('A')).toBe(false);
    step(scene, 120, () => !inside(scene).sprites.get('A')!.path.length);
    expect(inside(scene).sprites.get('A')).toMatchObject({ phase: 'floor', at: { zone: 'storage' } });
  });

  for (const [when, lifted] of [['waiting for the storage crane', false], ['on the storage crane', true]] as const) {
    it(`a crate brought back while ${when} rides past freight and never takes the tube`, () => {
      const scene = new Scene();
      const a = crate('A', 'storage', 1);
      serve(scene, [a], 1000);
      step(scene, 3);
      serve(scene, [{ ...a, archived: true, archivedAt: 5 }], 2000);
      if (lifted) step(scene, 60, () => inside(scene).cranes.storage.holding === 'A');
      expect(inside(scene).cranes.storage.holding).toBe(lifted ? 'A' : null);
      serve(scene, [{ ...a, zone: 'working', zoneSince: 3 }], 3000);
      step(scene, 120, () => {
        expect(inside(scene).tube.trip).toBeNull();
        const s = sprite(scene, 'A');
        return !s.path.length && !s.next;
      });
      expect(inside(scene).sprites.get('A')).toMatchObject({ phase: 'floor', at: { zone: 'working' } });
    });
  }

  it('a crate removed from the factory while the gantry waits to catch it does not block the tube', () => {
    const scene = new Scene();
    const a = { ...crate('A', 'storage', 1), archived: true, archivedAt: 5 };
    const b = crate('B', 'storage', 2);
    serve(scene, [crate('A', 'storage', 1), b], 1000);
    step(scene, 3);
    serve(scene, [a, b], 2000);
    step(scene, 120, () => inside(scene).gantryJobs.has('A') && inside(scene).gantry.holding !== 'A');
    expect(inside(scene).gantryJobs.has('A')).toBe(true);
    serve(scene, [b], 3000);
    serve(scene, [{ ...b, archived: true, archivedAt: 6 }], 3001);
    step(scene, 300, () => inside(scene).sprites.get('B')!.phase === 'yard');
    expect(inside(scene).sprites.get('B')!.phase).toBe('yard');
  });
});

describe('cranes never deadlock', () => {
  const phaseOf = (scene: Scene, id: string) => scene.inspect().sprites.get(id)!.phase;
  const moving = (scene: Scene, id: string) => {
    const s = sprite(scene, id);
    return s.path.length > 0 || !!s.next;
  };

  it('a crate leaving storage while another arrives: neither gets stuck at the shared transfer point', () => {
    // Timings that used to leave the storage crane hovering over a crate waiting for that same crane.
    for (const delay of [7.25, 8, 9, 9.5]) {
      const scene = new Scene();
      const a = crate('A', 'storage', 1);
      const b = crate('B', 'working', 2);
      serve(scene, [a, b], 1000);
      step(scene, 3);
      serve(scene, [a, { ...b, zone: 'storage', zoneSince: 3 }], 2000);
      step(scene, delay);
      serve(scene, [{ ...a, zone: 'working', zoneSince: 4 }, { ...b, zone: 'storage', zoneSince: 3 }], 3000);
      step(scene, 120);
      expect([moving(scene, 'A'), moving(scene, 'B')], `delay ${delay}`).toEqual([false, false]);
    }
  }, 60_000);

  it('archiving a crate while a recalled one is unloaded at the freight station: both get where they are going', () => {
    for (const [zone, delay] of [['dock', 1], ['dock', 5], ['working', 3], ['working', 7], ['storage', 20.5]] as const) {
      const scene = new Scene();
      const a = crate('A', zone, 1);
      const b = { ...crate('B', 'storage', 2), archived: true, archivedAt: 5 };
      serve(scene, [a, b], 1000);
      step(scene, 3);
      serve(scene, [a, { ...b, archived: false }], 2000);
      step(scene, delay);
      serve(scene, [{ ...a, archived: true, archivedAt: 6 }, { ...b, archived: false }], 3000);
      step(scene, 300);
      expect(phaseOf(scene, 'A'), `${zone} ${delay}`).toBe('yard');
      expect([phaseOf(scene, 'B'), moving(scene, 'B')], `${zone} ${delay}`).toEqual(['floor', false]);
    }
  }, 120_000);
});

describe('piles', () => {
  const internals = (scene: Scene) => scene.inspect();

  it('with the dock full, a crate never piles on a spot: it rides round the loop without stopping, and turns in once one frees', () => {
    const scene = new Scene();
    const cap = NET.dock.slots.length;
    const queued = Array.from({ length: cap }, (_, i) => crate(`q${i}`, 'dock', i));
    const late = { ...crate('late', 'working', 1), zone: 'dock' as const, zoneSince: 500 };
    serve(scene, [...queued, crate('late', 'working', 1)], 1000);
    step(scene, 5);
    serve(scene, [...queued, late], 2000);
    const onSpot = () => NET.dock.slots.some((q) => Math.hypot(q.pos.x - sprite(scene, 'late').x, q.pos.y - sprite(scene, 'late').y) < CRATE_W);
    let stopped = false;
    let touched = false;
    for (let t = 0; t < 45; t += 1 / 60) {
      scene.update(1 / 60);
      const s = sprite(scene, 'late');
      stopped ||= !s.path.length && !s.next;
      touched ||= onSpot();
    }
    expect([stopped, touched]).toEqual([false, false]);
    // The front crate leaves: the queue moves up, and the rider comes round and takes the back spot.
    serve(scene, [{ ...queued[0], zone: 'working', zoneSince: 3000 }, ...queued.slice(1), late], 3000);
    step(scene, 120, () => !sprite(scene, 'late').path.length && !sprite(scene, 'late').next);
    const back = NET.dock.slots[cap - 1].pos;
    expect([sprite(scene, 'late').x, sprite(scene, 'late').y]).toEqual([back.x, back.y]);
  });

  it('with every assembler taken, crates wait their turn on the belt in, the next one rides the loop, and all move up as one frees', () => {
    const scene = new Scene();
    const cap = NET.working.slots.length;
    const waits = NET.working.waits;
    const busy = Array.from({ length: cap + waits.length + 1 }, (_, i) => crate(`w${i}`, 'working', i));
    serve(scene, busy, 1000);
    const settled = (id: string) => !sprite(scene, id).path.length && !sprite(scene, id).next;
    step(scene, 60, () => busy.slice(0, cap + waits.length).every((c) => settled(c.id)));
    const pos = (id: string) => ({ x: sprite(scene, id).x, y: sprite(scene, id).y });
    expect(busy.slice(cap, cap + waits.length).map((c) => pos(c.id))).toEqual(waits.map((w) => ({ x: w.pos.x, y: w.pos.y })));
    const rider = busy[busy.length - 1].id;
    expect(settled(rider)).toBe(false);
    // An assembler frees: the front waiter takes it, the next moves up, and the rider comes round to the back place.
    serve(scene, [{ ...busy[0], zone: 'storage', zoneSince: 3000 }, ...busy.slice(1)], 3000);
    step(scene, 120, () => busy.slice(1).every((c) => settled(c.id)));
    expect(pos(busy[cap].id)).toEqual(NET.working.slots[0].pos);
    expect(busy.slice(cap + 1).map((c) => pos(c.id))).toEqual(waits.map((w) => ({ x: w.pos.x, y: w.pos.y })));
  });

  it('new crates past intake\'s spot and its place to wait stay in the hopper until there is room on the belt', () => {
    const scene = new Scene();
    const n = NET.intake.slots.length + NET.intake.waits.length;
    const fresh = Array.from({ length: n + 1 }, (_, i) => ({ ...crate(`i${i}`, 'intake', i), turns: 0 }));
    serve(scene, [], 1000);
    serve(scene, fresh, 1500);
    step(scene, 20);
    const last = fresh[n].id;
    expect(sprite(scene, last).inHopper).toBe(true);
    // The front one gets its first prompt: the others move up, and the last comes out of the hopper.
    serve(scene, [{ ...fresh[0], zone: 'working', zoneSince: 2000, turns: 1 }, ...fresh.slice(1)], 2000);
    step(scene, 60, () => !sprite(scene, last).inHopper && !sprite(scene, last).path.length && !sprite(scene, last).falling);
    expect(sprite(scene, last).inHopper).toBeFalsy();
    const w = NET.intake.waits[0].pos;
    expect([sprite(scene, last).x, sprite(scene, last).y]).toEqual([w.x, w.y]);
  });

  it('stack in the order crates are physically placed there, not by session timestamps', () => {
    const scene = new Scene();
    const cap = NET.storage.slots.length;
    const full = Array.from({ length: cap }, (_, i) => crate(`s${i}`, 'storage', i));
    const others = Array.from({ length: cap - 1 }, (_, i) => crate(`o${i}`, 'working', 20 + i));
    const first = crate('first', 'dock', 1);
    const last = crate('last', 'dock', 1);
    serve(scene, [...full, ...others, first, last], 1000);
    const { sprites } = internals(scene);
    const resting = () => [...sprites.values()].every((s) => !s.path.length && !s.next);
    const stored = (c: CrateView, since: number) => ({ ...c, zone: 'storage' as const, zoneSince: since });
    // "first" is placed on spot 0's pile first, even though its session's timestamp is the newer one; the others fill
    // the remaining spots' second layer, so "last" lands on spot 0 again.
    serve(scene, [...full, ...others, stored(first, 60), last], 2000);
    step(scene, 120, resting);
    serve(scene, [...full, ...others.map((o) => stored(o, 30)), stored(first, 60), last], 3000);
    step(scene, 300, resting);
    serve(scene, [...full, ...others.map((o) => stored(o, 30)), stored(first, 60), stored(last, 10)], 4000);
    step(scene, 120, resting);
    expect(sprites.get('last')!.at.slot).toBe(sprites.get('first')!.at.slot);
    expect(sprites.get('last')!.pileRank).toBe(0);
    const inFront = () => {
      const order = internals(scene).drawOrder().map(([id]) => id);
      return order.indexOf('last') > order.indexOf('first');
    };
    expect(inFront()).toBe(true);
    // Crates set down by different routes can rest a hair apart; the one placed last still goes in front.
    sprites.get('first')!.y += 0.01;
    expect(inFront()).toBe(true);
  });

  it('are last in, first out: the newest crate is on top, drawn last, and the first to leave the pile', () => {
    const scene = new Scene();
    const cap = NET.storage.slots.length;
    const crates = Array.from({ length: 2 * cap + 1 }, (_, i) => crate(`c${i}`, 'storage', 100 + i));
    // A full yard piles up evenly from its first spot: a second layer, then a third on spot 0.
    const { sprites } = internals(scene);
    const settle = () => step(scene, 300, () => [...sprites.values()].every((sp) => !sp.path.length && !sp.next && sp.settled !== undefined));
    serve(scene, crates.slice(0, cap), 1000);
    serve(scene, crates.slice(0, 2 * cap), 2000);
    settle();
    serve(scene, crates, 3000);
    settle();
    const pile = ['c0', `c${cap}`, `c${2 * cap}`];
    expect(pile.map((id) => sprites.get(id)!.at.slot)).toEqual([0, 0, 0]);

    // Drawn bottom to top in arrival order, each one higher than the one under it.
    const order = internals(scene).drawOrder().map(([id]) => id).filter((id) => pile.includes(id));
    expect(order).toEqual(pile);
    const heights = pile.map((id) => internals(scene).pileOffset(sprites.get(id)!).y);
    expect(heights[1]).toBeLessThan(heights[0]);
    expect(heights[2]).toBeLessThan(heights[1]);

    // A spot frees up: the top of a pile moves into it; nothing under a top moves.
    const leaving = ['c1', `c${cap + 1}`];
    serve(scene, crates.filter((c) => !leaving.includes(c.id)), 4000);
    const moved = [...sprites].filter(([id, sp]) => !leaving.includes(id) && sp.at.slot === 1).map(([id]) => id);
    expect(moved).toHaveLength(1);
    expect(Number(moved[0].slice(1))).toBeGreaterThanOrEqual(cap);
    expect(pile.map((id) => sprites.get(id)!.at.slot)).toEqual([0, 0, 0]);
  });
});

describe('freight tube and warehouse', () => {
  const st = (scene: Scene, id: string) => (scene.inspect()).sprites.get(id)!;

  it('a crate is let go over the tube only once the gantry waits over the far mouth, never stops inside, and is caught there in mid-air', () => {
    const scene = new Scene();
    const { tube, gantry } = scene.inspect();
    const a = crate('A', 'storage', 1);
    serve(scene, [a], 1000);
    step(scene, 3);
    serve(scene, [{ ...a, archived: true, archivedAt: 5 }], 2000);
    let droppedUnwatched = false;
    let stopped = false;
    let d = -1;
    let caughtAt: { x: number; y: number } | undefined;
    step(scene, 120, () => {
      const trip = tube.trip;
      if (trip && trip.state !== 'reserved' && trip.state !== 'out') {
        if (d < 0 && gantry.waitingFor !== 'A') droppedUnwatched = true;
        if (trip.d <= d) stopped = true;
        d = trip.d;
      }
      if (!caughtAt && gantry.holding === 'A') caughtAt = { ...st(scene, 'A') };
      return st(scene, 'A').phase === 'yard' && !gantry.holding;
    });
    expect(droppedUnwatched).toBe(false);
    expect(stopped).toBe(false);
    expect(d).toBeGreaterThan(0);
    expect(caughtAt).toMatchObject(TUBE.mouths.warehouse);
    expect(scene.stackOf('A')).toContain('A');
    expect(tube.trip).toBeNull();
  });

  it('a fired crate slows as it climbs out of the far elbow, and comes out slowly', () => {
    const tube = new Tube();
    tube.reserve('A', 'warehouse');
    tube.load('A');
    const climb: number[] = [];
    for (let f = 0; f < 600 && tube.trip!.state !== 'out'; f++) {
      tube.update(1 / 60);
      if (tube.trip!.d > Tube.length - TUBE.bend) climb.push(tube.trip!.v);
    }
    expect(tube.trip!.state).toBe('out');
    expect(climb.length).toBeGreaterThan(1);
    expect(climb.every((v, i) => i === 0 || v <= climb[i - 1])).toBe(true);
    expect(climb[0]).toBeGreaterThan(TUBE.out * 3);
    expect(climb.at(-1)).toBeLessThan(TUBE.out * 1.2);
  });

  it('the tube carries one crate at a time: the next goes in once the last has been caught', () => {
    const scene = new Scene();
    const { tube, sprites } = scene.inspect();
    const a = crate('A', 'dock', 100);
    const b = crate('B', 'storage', 100);
    serve(scene, [a, b], 1000);
    step(scene, 10);
    serve(scene, [{ ...a, archived: true, archivedAt: 2000 }, { ...b, archived: true, archivedAt: 2001 }], 2000);
    let both = false;
    step(scene, 240, () => {
      if ([...sprites.values()].filter((s) => s.phase === 'tube').length > 1) both = true;
      return ['A', 'B'].every((id) => st(scene, id).phase === 'yard');
    });
    expect(both).toBe(false);
    expect(['A', 'B'].map((id) => st(scene, id).phase)).toEqual(['yard', 'yard']);
    expect(tube.trip).toBeNull();
  });

  it('archived crates go through the tube to the warehouse and get stacked; bringing one back reverses the trip', () => {
    const scene = new Scene();
    let a = crate('A', 'dock', 100);
    serve(scene, [a], 1000);
    a = { ...a, archived: true, archivedAt: 2000, zone: 'storage' };
    serve(scene, [a], 2000);

    step(scene, 120, () => st(scene, 'A').phase === 'yard');
    expect(st(scene, 'A').phase).toBe('yard');
    expect(scene.stackOf('A')).toContain('A');
    expect(st(scene, 'A').x).toBeGreaterThan(1600);

    a = { ...a, archived: false, zone: 'storage' };
    serve(scene, [a], 3000);
    const freight = scene.inspect().cranes.freight;
    let caughtAt: { x: number; y: number } | undefined;
    step(scene, 180, () => {
      if (!caughtAt && freight.holding === 'A') caughtAt = { ...st(scene, 'A') };
      const s = st(scene, 'A');
      return s.phase === 'floor' && !s.path.length && !s.next && s.at.zone === 'storage';
    });
    expect(caughtAt).toMatchObject(TUBE.mouths.factory);
    const back = st(scene, 'A');
    expect(back.phase).toBe('floor');
    expect(back.x).toBeLessThan(1600);
    expect(scene.tube.trip).toBeNull();
  });

  it('two crates brought back come home one after the other', () => {
    const scene = new Scene();
    const a = { ...crate('A', 'storage', 1), archived: true, archivedAt: 5 };
    const b = { ...crate('B', 'storage', 2), archived: true, archivedAt: 6 };
    serve(scene, [a, b], 1000);
    serve(scene, [{ ...a, archived: false }, { ...b, archived: false }], 2000);
    step(scene, 300, () => ['A', 'B'].every((id) => st(scene, id).phase === 'floor' && !st(scene, id).path.length));
    expect(['A', 'B'].map((id) => st(scene, id).phase)).toEqual(['floor', 'floor']);
    expect(['A', 'B'].map((id) => st(scene, id).at.zone)).toEqual(['storage', 'storage']);
  });

  it('when a recalled crate shoots out of the warehouse while you watch, the view follows it home', () => {
    const scene = new Scene();
    const followed: string[] = [];
    scene.onFollow = (where) => {
      followed.push(where);
      scene.panTo(where);
    };
    const old = { ...crate('old', 'storage', 1), archived: true, archivedAt: 5 };
    serve(scene, [old], 1000);
    scene.panTo('warehouse');
    serve(scene, [{ ...old, archived: false }], 2000);
    step(scene, 120, () => scene.tube.trip?.state === 'flying');
    expect(followed).toEqual([]);
    step(scene, 30, () => followed.length > 0);
    expect(followed).toEqual(['factory']);
    // Only once it has crossed onto the factory page.
    expect(st(scene, 'old').x).toBeLessThan(WAREHOUSE_X);
    expect(st(scene, 'old').x).toBeGreaterThan(WAREHOUSE_X - 10);
    expect(scene.onWarehouse).toBe(false);
  });

  it('a crate sent off to the warehouse is never followed', () => {
    const scene = new Scene();
    const followed: string[] = [];
    scene.onFollow = (where) => followed.push(where);
    const c = crate('done', 'storage', 1);
    serve(scene, [c], 1000);
    step(scene, 60);
    serve(scene, [{ ...c, archived: true, archivedAt: 5 }], 2000);
    step(scene, 120, () => st(scene, 'done').phase === 'yard');
    expect(st(scene, 'done').phase).toBe('yard');
    expect(followed).toEqual([]);
    expect(scene.onWarehouse).toBe(false);
  });

  it('crates archived before the page loaded are already on the stacks', () => {
    const scene = new Scene();
    serve(scene, [{ ...crate('old', 'storage', 1), archived: true, archivedAt: 5 }], 1000);
    expect(st(scene, 'old').phase).toBe('yard');
    expect(st(scene, 'old').x).toBeGreaterThan(1600);
  });
});

describe('warehouse layout', () => {
  it("keeps every crate spot within the crane's reach, clear of its supports and of the tube", async () => {
    const { STACKS, SPOTS } = await import('../web/warehouse');
    const mouth = TUBE.mouths.warehouse;
    expect(SPOTS.length).toBeGreaterThanOrEqual(90);
    for (const c of SPOTS) {
      // The tube runs in from the platform's edge to its mouth, an elbow about a crate across.
      const clearOfTube = c.x - CRATE_W / 2 > mouth.x + CRATE_W || c.y + CRATE_H / 2 < mouth.y - CRATE_H || c.y - CRATE_H / 2 > mouth.y + CRATE_H;
      expect(clearOfTube).toBe(true);
      // The supports stop at the track ends, so the lift only gets within a support's half-width of them.
      expect(c.x).toBeGreaterThanOrEqual(STACKS.track.left + STACKS.support.hw);
      expect(c.x).toBeLessThanOrEqual(STACKS.track.right - STACKS.support.hw);
      expect(c.y + CRATE_H / 2).toBeLessThan(STACKS.track.front - STACKS.support.hd);
      // The parked lift (30px tall) sits above every crate (piles rise straight up, off no other spot).
      expect(c.y - CRATE_H / 2).toBeGreaterThan(STACKS.home.y + 15);
    }
    // ...and out along the arm, clear of the crane's post.
    expect(STACKS.home.y - 15).toBeGreaterThan(STACKS.track.back + STACKS.support.hd);
    // The mouth is in from the left end of the crane's track, so the crane reaches it.
    expect(mouth.x).toBeGreaterThan(STACKS.track.left + STACKS.support.hw);
  });

  it('a crate archived again before it could leave ends up on the spot the server gave it, not under a newcomer', () => {
    const scene = new Scene();
    const a = { ...crate('A', 'dock', 1), archived: true, archivedAt: 100 };
    const b = crate('B', 'dock', 2);
    serve(scene, [a, b], 1000);
    step(scene, 1);
    // A is brought back and B archived, given A's spot; then A is archived again before the gantry fetched it, so it
    // is still on that spot, while the server gives it a new one.
    const back = { ...a, archived: false, reactivationCount: 1, zone: 'dock' as const, zoneSince: 2000 };
    serve(scene, [back, { ...b, archived: true, archivedAt: 2000 }], 2000);
    const placed = serve(scene, [{ ...back, archived: true, archivedAt: 2100 }, { ...b, archived: true, archivedAt: 2000 }], 2100);
    expect(placed.get('A')!.slot).not.toBe(placed.get('B')!.slot);
    step(scene, 120, () => !scene.inspect().gantryJobs.size && sprite(scene, 'B').phase === 'yard');
    const stacks = scene.inspect().yards.warehouse.piles;
    for (const id of ['A', 'B']) expect(stacks.where(id)).toEqual({ index: placed.get(id)!.slot, level: 0 });
  });
});

/** Piles behave the same in every yard: each case builds a yard with a pile three high and sends its bottom crate off. */
describe.each([
  {
    yard: 'storage' as const,
    crates: () => Array.from({ length: NET.storage.slots.length * 2 + 1 }, (_, i) => crate(`s${i}`, 'storage', i)),
    leave: (c: CrateView) => ({ ...c, zone: 'dock' as const, zoneSince: 3000 }),
  },
  {
    yard: 'warehouse' as const,
    crates: () => Array.from({ length: SPOTS.length * 2 + 1 }, (_, i) => ({ ...crate(`w${i}`, 'storage', i), archived: true, archivedAt: 500 + i })),
    leave: (c: CrateView) => ({ ...c, archived: false, reactivationCount: 1, zone: 'dock' as const, zoneSince: 3000 }),
  },
])('a crate buried in a $yard pile', ({ yard, crates, leave }) => {
  it('is dug out: nothing is lifted from under another, piled crates never sink, and the pile ends in the server\'s order', () => {
    const scene = new Scene();
    const all = crates();
    serve(scene, all, 1000);
    step(scene, 30);
    const { piles, crane } = scene.inspect().yards[yard];
    const from = piles.stacks.findIndex((st) => st.length === 3);
    const buried = piles.stacks[from][0];
    const after = serve(scene, all.map((c) => (c.id === buried ? leave(c) : c)), 3000);
    const problems: string[] = [];
    let lifted = false;
    for (let t = 0; t < 150; t += 1 / 60) {
      const was = new Map(piles.stacks.flatMap((st, index) => st.map((id, level) => [id, { index, level, top: level === st.length - 1 }] as const)));
      const holding = crane.holding;
      scene.update(1 / 60);
      if (crane.holding && crane.holding !== holding && was.get(crane.holding)?.top === false) problems.push(`${crane.holding} lifted from under another`);
      for (const [id, w] of was) {
        const now = piles.where(id);
        if (now?.index === w.index && now.level !== w.level) problems.push(`${id} sank from level ${w.level} to ${now.level}`);
      }
      lifted ||= crane.holding === buried;
      if (lifted && !crane.busy && !piles.where(buried)) break;
    }
    expect(problems).toEqual([]);
    expect(lifted).toBe(true);
    const order = [...after].filter(([, p]) => p.area === yard && p.slot === from).sort((a, b) => b[1].rank - a[1].rank).map(([id]) => id);
    expect(piles.stacks[from]).toEqual(order);
  }, 120_000);

  it('alone in its pile, is lifted straight off: nothing is set down on it while it waits to leave', () => {
    const scene = new Scene();
    // One crate a pile, and one pile of two.
    const all = crates().slice(0, (crates().length + 1) / 2);
    serve(scene, all, 1000);
    step(scene, 30);
    const { piles } = scene.inspect().yards[yard];
    const from = piles.stacks.findIndex((st) => st.length === 1);
    const alone = piles.stacks[from][0];
    serve(scene, all.map((c) => (c.id === alone ? leave(c) : c)), 3000);
    const landed = new Set<string>();
    for (let t = 0; t < 150 && piles.where(alone); t += 1 / 60) {
      scene.update(1 / 60);
      for (const id of piles.stacks[from]) if (id !== alone && piles.where(alone)) landed.add(id);
    }
    expect([...landed]).toEqual([]);
    expect(piles.where(alone)).toBeUndefined();
  }, 120_000);
});
