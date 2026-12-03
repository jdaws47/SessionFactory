import type { CrateView } from '../src/shared/types';
import { BELT_SPEED, NET } from '../web/belts';
import { CRATE_H, CRATE_W } from '../web/layout';
import { sectionKey } from '../web/paint';
import { Scene, type Sprite } from '../web/scene';
import { serve } from './helpers';

export function crate(id: string, zone: CrateView['zone'], zoneSince: number): CrateView {
  return { id, sessionIds: [id], cwd: '/cr', repo: 'cr', label: id, labelSource: 'auto', zone, zoneSince, turns: 2, startedAt: zoneSince, updatedAt: zoneSince, archived: false, archiveCount: 0, reactivationCount: 0 };
}

export interface FloorRun {
  /** The biggest overlap between two crates that aren't piled (0..1 of a crate), and which pair and frame. */
  worst: number;
  worstPair: string;
  /** Crates still on their way once the floor has had time to settle. */
  stuck: string[];
  overlapFrames: number;
  /** The biggest single-frame move of any crate, in px. */
  worstJump: number;
  /** Crates not standing exactly on their server spot once settled. */
  misplaced: string[];
  /** The first time a crate moved without its belt section carrying it (or further than the belt ran), if ever. */
  offBelt?: string;
}

/**
 * A floor of `count` sessions with a random change every `every` frames for 50s, then time to settle. With
 * `archive`, a tenth of the changes archive a crate or bring one back. Reports what never settled, overlaps between
 * crates (other than piles), the biggest single-frame move, crates not on their server spot once settled, and any
 * crate that moved along a belt without that belt's section carrying it exactly as far.
 */
export function runFloor(seed: number, count = 12, every = 70, { archive = false, seconds = 90 } = {}): FloorRun {
  const dt = 1 / 60;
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
  let offBelt: string | undefined;
  const prev = new Map<string, { x: number; y: number }>();
  // Pairs stacked in a pile overlap by design until they have first moved apart: crates on the same spot, and a
  // crate landing on (or lifting off) a pile.
  const piled = new Set<string>();
  const settled = (s: Sprite) => !s.path.length && !s.next;
  const landing = (a: Sprite, b: Sprite) => settled(b) && a.currentTo.zone === b.at.zone && a.currentTo.slot === b.at.slot;
  const held = () => new Set([...Object.values(internals.cranes), internals.gantry].map((c) => c.holding));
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
    // Which belt section each crate riding a belt stands on, and how far every section has run, before the frame.
    const lifted = held();
    const riding = new Map<string, { x: number; y: number; key: string }>();
    for (const [id, s] of internals.sprites) {
      const target = s.path[0] ?? s.next?.path[0];
      if (!target?.track || target.crane || lifted.has(id) || s.phase === 'cargo' || s.phase === 'yard') continue;
      riding.set(id, { x: s.x, y: s.y, key: sectionKey(target.track, target.track.sectionOf(target.track.project(s))) });
    }
    const ran = new Map(internals.beltOffset);
    scene.update(dt);
    for (const [id, was] of riding) {
      const s = internals.sprites.get(id);
      if (!s || offBelt) continue;
      const moved = Math.hypot(s.x - was.x, s.y - was.y);
      const belt = (internals.beltOffset.get(was.key) ?? 0) - (ran.get(was.key) ?? 0);
      if (moved > 1e-6 && (Math.abs(belt - BELT_SPEED * dt) > 1e-6 || moved > belt + 1e-6)) offBelt = `${id} moved ${moved.toFixed(2)}px on ${was.key}, which ran ${belt.toFixed(2)}px, at frame ${f}`;
    }
    const nowHeld = held();
    const list = [...internals.sprites.entries()].filter(([id, s]) => !nowHeld.has(id) && s.phase !== 'cargo' && s.phase !== 'yard');
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const [ia, a] = list[i];
        const [ib, b] = list[j];
        const key = `${ia}/${ib}`;
        const ox = Math.max(0, CRATE_W - Math.abs(a.x - b.x));
        const oy = Math.max(0, CRATE_H - Math.abs(a.y - b.y));
        const o = (ox * oy) / (CRATE_W * CRATE_H);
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
  return { worst, worstPair, stuck, overlapFrames, worstJump, misplaced, offBelt };
}
