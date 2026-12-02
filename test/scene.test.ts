import { describe, expect, it, vi } from 'vitest';
import { LOOP, NET } from '../web/belts';
import { sectionKey } from '../web/paint';
import { Scene, type Sprite } from '../web/scene';
import { WAREHOUSE_X } from '../web/warehouse';
import type { CrateView } from '../src/shared/types';
import { serve } from './helpers';

function crate(id: string, zone: CrateView['zone'], zoneSince: number): CrateView {
  return { id, sessionIds: [id], cwd: '/cr', repo: 'cr', label: id, labelSource: 'auto', zone, zoneSince, turns: 2, startedAt: zoneSince, updatedAt: zoneSince, archived: false, archiveCount: 0, reactivationCount: 0 };
}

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
  /**
   * A floor of `count` sessions with a random change every `every` frames for 50s, then time to settle. With
   * `archive`, a tenth of the changes archive a crate or bring one back. Reports what never settled, overlaps
   * between crates (other than piles), the biggest single-frame move, and crates not on their server spot once settled.
   */
  function overlapTest(seed: number, count = 12, every = 70, { archive = false, seconds = 90 } = {}) {
    let r = seed;
    const rnd = () => ((r = (r * 16807) % 2147483647) - 1) / 2147483646;
    const zones: CrateView['zone'][] = ['working', 'dock', 'dock', 'alert', 'storage'];
    const scene = new Scene();
    const ids = Array.from({ length: count }, (_, i) => `c${i}`);
    let crates = ids.map((id, i) => crate(id, zones[i % zones.length], i));
    let clock = 1000;
    let placed = serve(scene, crates, clock);
    const internals = scene.inspect();
    let worst = 0;
    let worstPair = '';
    let overlapFrames = 0;
    let worstJump = 0;
    const prev = new Map<string, { x: number; y: number }>();
    // Pairs stacked in a pile overlap by design until they have first moved apart: crates on the same spot, and a
    // crate landing on (or lifting off) a pile.
    const piled = new Set<string>();
    const settled = (s: Sprite) => !s.path.length && !s.next;
    const landing = (a: Sprite, b: Sprite) => settled(b) && a.currentTo.zone === b.at.zone && a.currentTo.slot === b.at.slot;
    // Piles the floor starts with are piles too.
    {
      const start = [...internals.sprites];
      for (let i = 0; i < start.length; i++) for (let j = i + 1; j < start.length; j++) if (Math.abs(start[i][1].x - start[j][1].x) < 1 && Math.abs(start[i][1].y - start[j][1].y) < 1) piled.add(`${start[i][0]}/${start[j][0]}`);
    }
    for (let f = 0; f < 60 * seconds; f++) {
      if (f < 60 * 50 && f % every === 0) {
        const pick = ids[Math.floor(rnd() * ids.length)];
        clock += 1000;
        const flip = archive && rnd() < 0.1;
        crates = crates.map((c) =>
          c.id !== pick ? c : flip ? { ...c, archived: !c.archived, archivedAt: clock } : { ...c, zone: zones[Math.floor(rnd() * zones.length)], zoneSince: clock },
        );
        placed = serve(scene, crates, clock);
      }
      scene.update(1 / 60);
      const held = new Set([...Object.values(internals.cranes), internals.gantry].map((c) => c.holding));
      const list = [...internals.sprites.entries()].filter(([id, s]) => !held.has(id) && s.phase !== 'cargo' && s.phase !== 'yard');
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          const [ia, a] = list[i];
          const [ib, b] = list[j];
          const key = `${ia}/${ib}`;
          const ox = Math.max(0, 118 - Math.abs(a.x - b.x));
          const oy = Math.max(0, 56 - Math.abs(a.y - b.y));
          const o = (ox * oy) / (118 * 56);
          const sameSpot = a.at.zone === b.at.zone && a.at.slot === b.at.slot && (settled(a) || settled(b));
          const stacked = Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;
          if (sameSpot || stacked || landing(a, b) || landing(b, a)) piled.add(key);
          if (o === 0) piled.delete(key);
          // Crates set down in the wagon sit in its pile.
          const inWagon = (s: Sprite) => Math.abs(s.x - 1406) < 20 && Math.abs(s.y - 673) < 20;
          if (piled.has(key) || (inWagon(a) && inWagon(b))) continue;
          if (o > 0.1) overlapFrames++;
          if (o > worst) {
            worst = o;
            worstPair = `${ia}/${ib} at frame ${f}`;
          }
        }
      }
      for (const [id, sp] of internals.sprites) {
        // Nothing ever jumps: a frame's move is at most the fastest belt/crane/train speed allows.
        const before = prev.get(id);
        const moved = before ? Math.hypot(sp.x - before.x, sp.y - before.y) : 0;
        if (before && sp.phase !== 'cargo' && sp.phase !== 'yard') worstJump = Math.max(worstJump, moved);
        prev.set(id, { x: sp.x, y: sp.y });
      }
    }
    const stuck = [...internals.sprites.entries()].filter(([, s]) => s.path.length || s.next).map(([id]) => id);
    // Once settled, every crate on the floor stands exactly on the spot the server gave it.
    const misplaced = crates
      .filter((c) => !c.archived)
      .filter((c) => {
        const p = placed.get(c.id)!;
        const sp = internals.sprites.get(c.id)!;
        const spot = NET[p.area as Exclude<typeof p.area, 'warehouse'>].slots[p.slot].pos;
        return sp.x !== spot.x || sp.y !== spot.y || sp.at.zone !== p.area || sp.at.slot !== p.slot;
      })
      .map((c) => c.id);
    return { worst, worstPair, stuck, overlapFrames, worstJump, misplaced };
  }

  for (const seed of [7, 42, 1234]) {
    it(`chaotic floor (seed ${seed}): a change every second never gridlocks, crates keep apart, nothing ever jumps`, () => {
      // Crates stepping aside for one that arrived out of turn go round the loop (about 15s a lap): time to settle.
      const { stuck, worstJump, overlapFrames, worstPair, misplaced } = overlapTest(seed, 12, 70, { seconds: 130 });
      expect(stuck).toEqual([]);
      expect(misplaced).toEqual([]);
      expect(overlapFrames, worstPair).toBe(0);
      expect(worstJump).toBeLessThan(6);
    }, 20_000);

    it(`realistic floor (seed ${seed}): 8 sessions, a change every 4s, crates keep apart`, () => {
      const { worstPair, stuck, overlapFrames, misplaced } = overlapTest(seed, 8, 240);
      expect(stuck).toEqual([]);
      expect(misplaced).toEqual([]);
      expect(overlapFrames, worstPair).toBe(0);
    }, 20_000);
  }

  // Busy floors that once ended in a standoff: crane swaps at the freight station, a pile's bottom crate holding
  // cells it no longer needed, a crate kept in the dock queue while it lapped the main loop.
  for (const seed of [1, 22, 73]) {
    it(`busy floor with archiving (seed ${seed}): 16 sessions never gridlock or drive through each other`, () => {
      const { stuck, overlapFrames, worstPair, misplaced } = overlapTest(seed, 16, 60, { archive: true, seconds: 150 });
      expect(stuck).toEqual([]);
      expect(misplaced).toEqual([]);
      expect(overlapFrames, worstPair).toBe(0);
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
  it('a crate lowered onto a pile or into the wagon never moves once it is down', () => {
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
          // Once a crate has been set down (not on a belt, not on a crane, train standing), it must not move at all.
          const resting = !s.path.length && !s.next && !held.includes(id) && !scene.train.moving;
          const at = { ...(s.phase === 'cargo' || s.phase === 'yard' ? { x: s.x, y: s.y } : internals.pileOffset(s)), resting };
          const before = drawn.get(id);
          if (before?.resting && resting) worst = Math.max(worst, Math.hypot(at.x - before.x, at.y - before.y));
          drawn.set(id, at);
        }
      }
    };
    // Three crates pile up in storage one after another, then the top two are archived into the wagon together.
    let now = movers;
    for (const [i, c] of movers.entries()) {
      now = now.map((m) => (m.id === c.id ? { ...m, zone: 'storage' as const, zoneSince: 100 + i } : m));
      serve(scene, [...full, ...now], 2000 + i);
      watch(40);
    }
    serve(scene, [...full, ...now.map((m, i) => (i > 0 ? { ...m, archived: true, archivedAt: 3000 + i } : m))], 3000);
    watch(90);
    expect([...internals.sprites.values()].filter((s) => s.phase === 'cargo' || s.phase === 'yard').length).toBe(2);
    expect(worst).toBeLessThan(0.5);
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

  it('a crate brought back while the freight crane holds it gives up its place in the wagon', () => {
    const scene = new Scene();
    const a = crate('A', 'storage', 1);
    const b = crate('B', 'storage', 2);
    serve(scene, [a, b], 1000);
    step(scene, 3);
    serve(scene, [{ ...a, archived: true, archivedAt: 5 }, b], 2000);
    step(scene, 60, () => inside(scene).cranes.freight.holding === 'A');
    expect(inside(scene).cranes.freight.holding).toBe('A');
    serve(scene, [a, b], 3000);
    step(scene, 60);
    serve(scene, [a, { ...b, archived: true, archivedAt: 6 }], 4000);
    step(scene, 60, () => inside(scene).sprites.get('B')!.wagonSlot !== undefined);
    expect(inside(scene).sprites.get('B')!.wagonSlot).toBe(0);
  });

  it('a crate dropped from the factory during a gantry job does not strand the train', () => {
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

  it('the crate underneath only looks buried once the new one has actually landed on it', () => {
    const scene = new Scene();
    const cap = NET.dock.slots.length;
    const queued = Array.from({ length: cap }, (_, i) => crate(`q${i}`, 'dock', i));
    const late = crate('late', 'working', 1);
    serve(scene, [...queued, late], 1000);
    step(scene, 5);
    serve(scene, [...queued, { ...late, zone: 'dock', zoneSince: 50 }], 2000);
    const view = scene.inspect();
    const bottom = view.sprites.get(`q${cap - 1}`)!;
    expect(view.covered(bottom)).toBe(false);
    step(scene, 60, () => !view.sprites.get('late')!.path.length && !view.sprites.get('late')!.next);
    expect(view.covered(bottom)).toBe(true);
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

describe('freight train and warehouse', () => {
  const st = (scene: Scene, id: string) => (scene.inspect()).sprites.get(id)!;

  it('crates in the wagon stack like a pile: the one loaded last sits on top, in front', () => {
    const scene = new Scene();
    const a = crate('A', 'dock', 100);
    const b = crate('B', 'storage', 100);
    serve(scene, [a, b], 1000);
    step(scene, 10);
    serve(scene, [{ ...a, archived: true, archivedAt: 2000 }, { ...b, archived: true, archivedAt: 2001 }], 2000);
    step(scene, 120, () => scene.train.cargo.length === 2);
    const [first, last] = scene.train.cargo;
    expect(st(scene, last).y).toBeLessThan(st(scene, first).y);
    const order = (scene.inspect()).drawOrder().map(([id]) => id);
    expect(order.indexOf(last)).toBeGreaterThan(order.indexOf(first));

    // At the warehouse the gantry unloads from the top: last loaded, first off.
    const stored: string[] = [];
    step(scene, 180, () => {
      for (const id of [first, last]) if (st(scene, id).phase === 'yard' && !stored.includes(id)) stored.push(id);
      return stored.length === 2;
    });
    expect(stored).toEqual([last, first]);
  });

  it('recalled crates come off the wagon at the factory from the top: last loaded, first off', () => {
    const scene = new Scene();
    const a = { ...crate('A', 'storage', 1), archived: true, archivedAt: 5 };
    const b = { ...crate('B', 'storage', 2), archived: true, archivedAt: 6 };
    serve(scene, [a, b], 1000);
    scene.panTo('warehouse');
    serve(scene, [{ ...a, archived: false }, { ...b, archived: false }], 2000);
    step(scene, 240, () => scene.train.cargo.length === 2 && scene.train.heading < 0);
    const loaded = [...scene.train.cargo];
    expect(loaded).toHaveLength(2);
    const freight = (scene.inspect()).cranes.freight;
    let firstOff: string | null = null;
    step(scene, 60, () => (firstOff = freight.holding) !== null);
    expect(firstOff).toBe(loaded[1]);
    // ...and the train stays until the other one is off too.
    step(scene, 120, () => !scene.train.cargo.length);
    expect(scene.train.cargo).toEqual([]);
    expect(scene.train.atFactory).toBe(true);
  });

  it('archived crates ride the train to the warehouse and get stacked; bringing one back reverses the trip', () => {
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
    step(scene, 180, () => {
      const s = st(scene, 'A');
      return s.phase === 'floor' && !s.path.length && !s.next && s.at.zone === 'storage';
    });
    const back = st(scene, 'A');
    expect(back.phase).toBe('floor');
    expect(back.x).toBeLessThan(1600);
    expect(scene.train.atFactory).toBe(true);
  });

  it('an idle train follows you to whichever page you are looking at', () => {
    const scene = new Scene();
    serve(scene, [], 1000);
    scene.panTo('warehouse');
    step(scene, 30, () => scene.train.atWarehouse);
    expect(scene.train.atWarehouse).toBe(true);
    scene.panTo('factory');
    step(scene, 30, () => scene.train.atFactory);
    expect(scene.train.atFactory).toBe(true);
  });

  it('when the train leaves the warehouse with a recalled crate, the view follows it home', () => {
    const scene = new Scene();
    const followed: string[] = [];
    scene.onFollowTrain = (where) => {
      followed.push(where);
      scene.panTo(where);
    };
    const old = { ...crate('old', 'storage', 1), archived: true, archivedAt: 5 };
    serve(scene, [old], 1000);
    scene.panTo('warehouse');
    serve(scene, [{ ...old, archived: false }], 2000);
    step(scene, 120, () => scene.train.heading < 0);
    expect(followed).toEqual([]);
    step(scene, 120, () => followed.length > 0);
    expect(followed).toEqual(['factory']);
    // Only once most of the train has crossed onto the factory page.
    expect(scene.train.x).toBeLessThan(WAREHOUSE_X);
    expect(scene.train.x).toBeGreaterThan(WAREHOUSE_X - 10);
    expect(scene.onWarehouse).toBe(false);
  });

  it('a train leaving the factory is never followed', () => {
    const scene = new Scene();
    const followed: string[] = [];
    scene.onFollowTrain = (where) => followed.push(where);
    const c = crate('done', 'storage', 1);
    serve(scene, [c], 1000);
    step(scene, 60);
    serve(scene, [{ ...c, archived: true, archivedAt: 5 }], 2000);
    let left = false;
    step(scene, 120, () => (left ||= scene.train.moving && scene.train.heading > 0) && scene.train.atWarehouse);
    expect(left).toBe(true);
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
  it('keeps every crate spot inside the building, clear of the train at its stop and of the gantry rails', async () => {
    const { STACKS, SPOTS, TRAIN } = await import('../web/warehouse');
    const p = STACKS.platform;
    const train = { left: TRAIN.warehouseX - TRAIN.half, right: TRAIN.warehouseX + TRAIN.half, top: TRAIN.railY - 34, bottom: TRAIN.railY + 42 };
    // The wagon fits a crate between the engines.
    expect(TRAIN.wagonW).toBeGreaterThanOrEqual(118 + 4);
    expect(TRAIN.half * 2 - 80).toBeGreaterThanOrEqual(TRAIN.wagonW);
    expect(SPOTS.length).toBeGreaterThanOrEqual(90);
    for (const c of SPOTS) {
      const clearOfTrain = c.x + 59 < train.left || c.x - 59 > train.right || c.y + 28 < train.top || c.y - 28 > train.bottom;
      expect(clearOfTrain).toBe(true);
      expect(c.x - 59).toBeGreaterThan(STACKS.rails.left + 4);
      expect(c.x + 59).toBeLessThan(STACKS.rails.right - 4);
      expect(c.y + 28).toBeLessThan(p.y + p.h);
      // The parked gantry trolley (30px tall) sits above every crate, even at the top of a pile.
      const top = (STACKS.shownLevels - 1) * STACKS.lift;
      expect(c.y - 28 - top).toBeGreaterThan(STACKS.home.y + 15);
      expect(c.x - 59 - top).toBeGreaterThan(STACKS.rails.left + 4);
    }
    // ...and short of the rail ends, so the supports show past it.
    expect(STACKS.home.y - 15).toBeGreaterThan(STACKS.rails.top);
    // The train stops clear of the gantry's left rail.
    expect(train.left).toBeGreaterThan(STACKS.rails.left + 10);
  });
});
