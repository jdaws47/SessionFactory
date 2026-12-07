import { describe, expect, it } from 'vitest';
import { ALL_TRACKS, fromHopper, LANE_BOTTOM, LANE_TOP, LOOP, NET, type Track, travel, YARD } from '../web/belts';
import { type Area, CRATE_W, type Point } from '../web/layout';

const zones = Object.keys(NET) as Area[];
const allSlots = zones.flatMap((zone) => NET[zone].slots.map((_, slot) => ({ zone, slot })));
/** Intake is only ever entered from the hopper. */
const destinations = allSlots.filter((s) => s.zone !== 'intake');

function distanceToBelts(p: Point): number {
  return Math.min(...ALL_TRACKS.map((t) => {
    const q = t.at(t.project(p));
    return Math.hypot(q.x - p.x, q.y - p.y);
  }));
}

describe('belt network', () => {
  it('only ever travels with the loop: right on the top lane, left on the bottom lane', () => {
    for (const from of allSlots) {
      for (const to of destinations) {
        const pts = travel(from, to);
        for (let i = 1; i < pts.length; i++) {
          const [a, b] = [pts[i - 1], pts[i]];
          if (a.y === LANE_TOP && b.y === LANE_TOP) expect(b.x).toBeGreaterThanOrEqual(a.x - 1e-6);
          if (a.y === LANE_BOTTOM && b.y === LANE_BOTTOM) expect(b.x).toBeLessThanOrEqual(a.x + 1e-6);
        }
      }
    }
  });

  it('never leaves the belts: every waypoint is on a belt or is a slot itself', () => {
    const slotPoints = zones.flatMap((z) => NET[z].slots.map((s) => s.pos));
    const isSlot = (p: Point) => slotPoints.some((s) => s.x === p.x && s.y === p.y);
    for (const from of allSlots) {
      for (const to of destinations) {
        for (const p of travel(from, to)) if (!isSlot(p)) expect(distanceToBelts(p), `${from.zone}->${to.zone}`).toBeLessThan(0.5);
      }
      for (const p of fromHopper(from).slice(1)) if (!isSlot(p)) expect(distanceToBelts(p)).toBeLessThan(0.5);
    }
  }, 60_000);

  it('gives every assembler its own entrance and exit', () => {
    for (const slot of NET.working.slots) {
      expect(slot.kind).toBe('stub');
      if (slot.kind === 'stub') expect(slot.divergeS).toBeLessThan(slot.mergeS);
    }
  });

  it('crates enter each assembler from its left side and leave from its right side', () => {
    NET.working.slots.forEach((slot, i) => {
      if (slot.kind !== 'stub') throw new Error('assembler spots are stubs');
      const into = travel({ zone: 'dock', slot: 0 }, { zone: 'working', slot: i });
      const [before, at] = into.slice(-3, -1);
      expect(before.y).toBeCloseTo(slot.pos.y);
      expect(before.x).toBeLessThan(at.x);
      const out = travel({ zone: 'working', slot: i }, { zone: 'dock', slot: 0 });
      const first = out.find((p) => p.x !== slot.pos.x || p.y !== slot.pos.y)!;
      expect(first.y).toBeCloseTo(slot.pos.y);
      expect(first.x).toBeGreaterThan(slot.pos.x);
    });
  });

  it('moves forward along the loading dock without leaving it', () => {
    const pts = travel({ zone: 'dock', slot: 3 }, { zone: 'dock', slot: 0 });
    expect(Math.max(...pts.map((p) => p.y))).toBeLessThanOrEqual(NET.dock.slots[0].pos.y + 0.5);
    expect(pts.every((p) => p.y > LANE_BOTTOM)).toBe(true);
  });

  it('the hopper drops straight onto the intake belt, centred under it', () => {
    const pts = fromHopper({ zone: 'intake', slot: 0 });
    expect(new Set(pts.slice(0, -1).map((p) => Math.round(p.x)))).toEqual(new Set([145]));
  });

  it("tags every leg with its own belt, so passing a zone's merge never counts as riding that zone's belt", () => {
    for (const from of allSlots.filter((s) => s.zone !== 'intake')) {
      for (const to of destinations) expect(travel(from, to).some((p) => p.track === NET.intake.track)).toBe(false);
    }
    const toWork = travel({ zone: 'dock', slot: 0 }, { zone: 'working', slot: 0 });
    expect(toWork.some((p) => p.track === LOOP)).toBe(true);
  });

  it("the dock's splitters stand in the gaps between its spots, and every spot sits centred on the same stretch of belt", async () => {
    const { JUNCTIONS } = await import('../web/belts');
    const belt = NET.dock.track;
    const xs = NET.dock.slots.map((q) => q.pos.x).sort((a, b) => a - b);
    const splitters = JUNCTIONS.filter((j) => j.main === belt && j.branches.some((b) => b.kind === 'splitter')).map((j) => j.at.x).sort((a, b) => a - b);
    // One in the gap ahead of every spot but the front (the entrance turns down there instead), clear of the crates
    // parked either side of it (118px wide; the block is 34px).
    expect(splitters).toHaveLength(xs.length - 1);
    for (let i = 1; i < xs.length; i++) {
      expect(splitters[i - 1] - 17).toBeGreaterThanOrEqual(xs[i - 1] + CRATE_W / 2);
      expect(splitters[i - 1] + 17).toBeLessThanOrEqual(xs[i] - CRATE_W / 2 + 2);
    }
    // Every spot sits centred on the same stretch of straight belt: half a spot to the splitter (or, at the front, the
    // entrance's turn down) ahead of it, and to the splitter behind it. No joint sits on the front's bend.
    const turn = belt.bends.find((b) => b.y === NET.dock.slots[0].pos.y && b.x < xs[0])!;
    const ahead = [turn.x, ...splitters];
    const half = (xs[1] - xs[0]) / 2;
    xs.forEach((x, i) => expect(x - ahead[i]).toBeCloseTo(half, 0));
    splitters.forEach((x, i) => expect(x - xs[i]).toBeCloseTo(half, 0));
    expect(belt.splits).toHaveLength(splitters.length);
  });

  it('belts meeting at one point meet at one junction, of at most four belts: the main belt and a branch either side', async () => {
    const { JUNCTIONS } = await import('../web/belts');
    for (const [i, j] of JUNCTIONS.entries()) {
      expect(JUNCTIONS.slice(i + 1).filter((k) => Math.hypot(k.at.x - j.at.x, k.at.y - j.at.y) < 1)).toEqual([]);
      expect(j.branches.length).toBeLessThanOrEqual(2);
      // Two branches leave or join on opposite sides of the main belt.
      if (j.branches.length === 2) {
        // Which side of the main belt a branch's leg lies, just off the junction.
        const side = ({ kind, track: t }: (typeof j.branches)[number]) => {
          const p = t.at(kind === 'splitter' ? 40 : t.total - 40);
          const s = j.main.project(j.at);
          const d = j.main.at(s + 1);
          const o = j.main.at(s);
          return Math.sign((d.x - o.x) * (p.y - o.y) - (d.y - o.y) * (p.x - o.x));
        };
        expect(side(j.branches[0])).toBe(-side(j.branches[1]));
      }
    }
  });

  it('a belt is drawn under the belt it merges into, so its end never shows on top of it', async () => {
    const { ALL_TRACKS, JUNCTIONS } = await import('../web/belts');
    for (const j of JUNCTIONS) for (const b of j.branches) if (b.kind === 'merger') expect(ALL_TRACKS.indexOf(b.track)).toBeLessThan(ALL_TRACKS.indexOf(j.main));
  });

  it('no belt feeds straight into another: one only ends where the next starts inside a machine', () => {
    const machines = Object.values(NET).flatMap((z) => z.slots.map((s) => s.pos));
    const fed: string[] = [];
    for (const a of ALL_TRACKS) {
      if (a.closed) continue;
      const end = a.pts[a.pts.length - 1];
      for (const b of ALL_TRACKS) {
        if (b === a || b.closed || Math.hypot(b.pts[0].x - end.x, b.pts[0].y - end.y) >= 1) continue;
        if (!machines.some((m) => Math.hypot(m.x - end.x, m.y - end.y) < 1)) fed.push(`${Math.round(end.x)},${Math.round(end.y)}`);
      }
    }
    expect(fed).toEqual([]);
  });

  it('every belt is cut into sections at its junctions, and nowhere else', async () => {
    const { JUNCTIONS } = await import('../web/belts');
    for (const t of ALL_TRACKS) {
      const at = JUNCTIONS.filter((j) => j.main === t).map((j) => t.project(j.at));
      for (const s of t.splits) expect(at.some((a) => Math.abs(a - s) < 1)).toBe(true);
      for (const a of at) if (t.closed || (a > 1 && a < t.total - 1)) expect(t.splits.some((s) => Math.abs(a - s) < 1)).toBe(true);
    }
    expect(LOOP.splits.length).toBeGreaterThan(1);
  });

  it('belts only ever meet at a splitter or a merger: none runs into or across another anywhere else', async () => {
    const { ALL_TRACKS, JUNCTIONS } = await import('../web/belts');
    const BELT = 30;
    // A belt into a machine and the belt out of it meet inside the machine.
    const machines = Object.values(NET).flatMap((z) => z.slots.map((s) => s.pos));
    const close = (p: { x: number; y: number }, q: { x: number; y: number }) => Math.hypot(p.x - q.x, p.y - q.y) < 1;
    const into = (a: Track, b: Track) => {
      const end = a.pts[a.pts.length - 1];
      return close(end, b.pts[0]) && machines.some((m) => close(m, end));
    };
    const joined = (a: Track, b: Track) => into(a, b) || into(b, a);
    const meetings: string[] = [];
    for (const a of ALL_TRACKS) {
      for (const b of ALL_TRACKS) {
        if (a === b || joined(a, b)) continue;
        // The junctions either of them branches at: close to one of those, they are turning off, joining, or sharing it.
        const at = JUNCTIONS.filter((j) => j.branches.some((k) => k.track === a || k.track === b)).map((j) => j.at);
        for (let s = 0; s <= a.total; s += 4) {
          const p = a.at(s);
          const q = b.at(b.project(p));
          if (Math.hypot(p.x - q.x, p.y - q.y) >= BELT) continue;
          // Both running along the belt one of them joins (an exit merging just before the next entry splits off).
          const mains = JUNCTIONS.filter((j) => j.branches.some((k) => k.track === a || k.track === b)).map((j) => j.main);
          if (mains.some((m) => {
            const r = m.at(m.project(p));
            return Math.hypot(r.x - p.x, r.y - p.y) < 2;
          })) continue;
          // Belts this close must be meeting at one of their junctions (within a corner's reach of it).
          if (!at.some((j) => Math.hypot(j.x - p.x, j.y - p.y) < BELT + 22)) meetings.push(`${Math.round(p.x)},${Math.round(p.y)}`);
        }
      }
    }
    expect(meetings).toEqual([]);
  });

  it('a crate leaves the dock down its own spot\'s way out onto the return lane: the front one by the entrance turning down', () => {
    const { chutes, track: lane } = NET.dock.exit!;
    const last = NET.dock.slots.length - 1;
    for (const slot of [0, 1, last]) {
      const pts = travel({ zone: 'dock', slot }, { zone: 'working', slot: 0 });
      expect(pts.some((p) => p.track === chutes[slot].track)).toBe(true);
      expect(pts.some((p) => p.track === lane)).toBe(true);
      // Every spot rides the entrance on to its splitter and only switches belts there: belts only change at junctions.
      const off = pts.findIndex((p) => p.track !== NET.dock.track);
      expect(off).toBeGreaterThan(0);
      if (slot !== 0) expect(Math.hypot(pts[off - 1].x - chutes[slot].track.pts[0].x, pts[off - 1].y - chutes[slot].track.pts[0].y)).toBeLessThan(0.01);
    }
    // The front spot sits on straight belt, its crate clear of the entrance's turn down in front of it.
    const turn = NET.dock.track.bends.find((b) => b.y === NET.dock.slots[0].pos.y && b.x < NET.dock.slots[0].pos.x)!;
    expect(NET.dock.slots[0].pos.x - CRATE_W / 2 - (turn.x + 22)).toBeGreaterThanOrEqual(0);
  });

  it('a crate turning down its chute stays clear of the crate on the spot ahead, and the front spot clear of the return lane\'s climb', async () => {
    const { REACH_X } = await import('../web/cells');
    const { DOCK_OUT_X } = await import('../web/belts');
    const xs = NET.dock.slots.map((q) => q.pos.x).sort((a, b) => a - b);
    const DOCK_SPACING_MAX = xs[1] - xs[0];
    for (const [i, chute] of NET.dock.exit!.chutes.entries()) {
      const spot = NET.dock.slots[i].pos.x;
      const ahead = xs.filter((x) => x < spot).pop();
      // The leftmost the crate gets on its way down is the chute's straight leg (the back spot's is the return lane's
      // start, so only its first drop counts).
      const leg = Math.min(...chute.track.pts.filter((p) => p.y < 640 && p.x > spot - DOCK_SPACING_MAX).map((p) => p.x));
      if (ahead !== undefined) expect(leg - ahead).toBeGreaterThanOrEqual(REACH_X);
    }
    expect(xs[0] - DOCK_OUT_X).toBeGreaterThanOrEqual(REACH_X);
    // The front chute joins the return lane on its straight run, more than a belt's width before it bends up to the loop.
    const front = NET.dock.exit!.chutes[0].track;
    expect(front.pts[front.pts.length - 1].x - (DOCK_OUT_X + 22)).toBeGreaterThanOrEqual(30);
  });

  it('the loading dock has at least four spots', () => {
    expect(NET.dock.slots.length).toBeGreaterThanOrEqual(4);
  });

  it('crates going opposite ways on the main loop never overlap', async () => {
    const { CRATE_H } = await import('../web/layout');
    expect(LANE_BOTTOM - LANE_TOP).toBeGreaterThanOrEqual(CRATE_H + 10);
  });

  it('the loop is closed', () => {
    const start = LOOP.at(0);
    const end = LOOP.at(LOOP.total - 0.001);
    expect(Math.hypot(start.x - end.x, start.y - end.y)).toBeLessThan(1);
  });
});

describe('floor placement', () => {
  it('storage crates are craned between the top belt and the yard', () => {
    const pts = travel({ zone: 'dock', slot: 0 }, { zone: 'storage', slot: 2 });
    const yard = NET.storage.slots[2];
    expect(yard.kind).toBe('crane');
    if (yard.kind === 'crane') {
      const [pickup, spot] = pts.slice(-2);
      expect(pickup).toMatchObject({ ...yard.pickup });
      expect(pickup.crane).toBeUndefined();
      expect(spot).toMatchObject({ ...yard.pos, crane: 'storage' });
    }
    const out = travel({ zone: 'storage', slot: 2 }, { zone: 'dock', slot: 0 });
    expect(out[1]).toMatchObject({ x: YARD.drop.x, y: YARD.drop.y, crane: 'storage' });
  });
});

describe('platforms', () => {
  it('size themselves around their contents, stay on screen, and keep their headers clear of the loop', async () => {
    const { AREAS, W, H } = await import('../web/layout');
    for (const [name, a] of Object.entries(AREAS)) {
      expect(a.x, name).toBeGreaterThanOrEqual(0);
      expect(a.y, name).toBeGreaterThanOrEqual(0);
      expect(a.x + a.w, name).toBeLessThanOrEqual(W);
      expect(a.y + a.h, name).toBeLessThanOrEqual(H);
      const above = a.y < LANE_TOP;
      if (above) expect(a.y + a.h, name).toBeLessThanOrEqual(LANE_TOP - 15);
      else expect(a.y, name).toBeGreaterThanOrEqual(LANE_BOTTOM + 15);
    }
  });

  it('line up the edges that face the main loop', async () => {
    const { AREAS } = await import('../web/layout');
    const top = [AREAS.intake, AREAS.working, AREAS.storage].map((a) => Math.round(a.y + a.h));
    const bottom = [AREAS.freight, AREAS.dock].map((a) => Math.round(a.y));
    expect(new Set(top).size).toBe(1);
    expect(new Set(bottom).size).toBe(1);
  });

  it('run intake, assembly hall, storage along the top and loading dock, freight along the bottom, left to right', async () => {
    const { AREAS } = await import('../web/layout');
    const { intake, working, storage, dock, freight } = AREAS;
    expect(intake.x < working.x && working.x < storage.x).toBe(true);
    expect(dock.x < freight.x).toBe(true);
    // Everything sits on the floor, below the canvas's top edge.
    for (const a of Object.values(AREAS)) expect(a.y).toBeGreaterThanOrEqual(8);
  });

  it('do not overlap each other', async () => {
    const { AREAS } = await import('../web/layout');
    const list = Object.entries(AREAS);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const [na, a] = list[i];
        const [nb, b] = list[j];
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        expect(apart, `${na} / ${nb}`).toBe(true);
      }
    }
  });

  it('centre the assembly hall on its machines', async () => {
    const { AREAS } = await import('../web/layout');
    const { MACHINE_COLUMNS } = await import('../web/belts');
    const hall = AREAS.working;
    const machinesCentre = (MACHINE_COLUMNS[0] + MACHINE_COLUMNS[MACHINE_COLUMNS.length - 1]) / 2;
    expect(Math.abs(hall.x + hall.w / 2 - machinesCentre)).toBeLessThanOrEqual(5);
  });
});

describe('screen bounds', () => {
  it('keeps every belt, and any crate riding it, on screen', async () => {
    const { W, CRATE_W } = await import('../web/layout');
    for (const t of ALL_TRACKS) {
      for (const p of t.pts) {
        expect(p.x - CRATE_W / 2).toBeGreaterThanOrEqual(0);
        expect(p.x + CRATE_W / 2).toBeLessThanOrEqual(W);
      }
    }
  });
});

describe('freight station layout', () => {
  it('centres the belt stop, the tube mouth and the crane between the belt legs, with rails clear of them', async () => {
    const { FREIGHT } = await import('../web/belts');
    const centre = (FREIGHT.inX + FREIGHT.outX) / 2;
    expect((FREIGHT.inX + FREIGHT.outX) / 2).toBe(centre);
    expect(FREIGHT.transfer.x).toBe(centre);
    expect(FREIGHT.mouth.x).toBe(centre);
    expect((FREIGHT.rails.left + FREIGHT.rails.right) / 2).toBe(centre);
    for (const rail of [FREIGHT.rails.left, FREIGHT.rails.right]) {
      for (const leg of [FREIGHT.inX, FREIGHT.outX]) expect(Math.abs(rail - leg) - 4 - 15).toBeGreaterThanOrEqual(4);
    }
  });

  it('archived crates are craned from the belt into the tube', () => {
    const pts = travel({ zone: 'dock', slot: 0 }, { zone: 'freight', slot: 0 });
    expect(pts[pts.length - 1]).toMatchObject({ crane: 'freight' });
  });
});

describe('storage yard layout', () => {
  it('centres the yard on its belt, keeps spots between the rails, the rails clear of the belt legs, and the transfer points a crate apart', async () => {
    const centre = (YARD.inX + YARD.outX) / 2;
    expect((YARD.columns[0] + YARD.columns[YARD.columns.length - 1]) / 2).toBe(centre);
    const { CRATE_W } = await import('../web/layout');
    // Crates (and lifted crates, 8% bigger) stay clear of the rails, which are 8px wide.
    const half = (CRATE_W * 1.08) / 2;
    for (const x of YARD.columns) {
      expect(x - half - (YARD.rails.left + 4)).toBeGreaterThanOrEqual(2);
      expect(YARD.rails.right - 4 - (x + half)).toBeGreaterThanOrEqual(2);
    }
    expect((YARD.rails.left + YARD.rails.right) / 2).toBe(centre);
    const beltHalfWidth = 15;
    const railHalfWidth = 4;
    for (const rail of [YARD.rails.left, YARD.rails.right]) {
      for (const leg of [YARD.inX, YARD.outX]) expect(Math.abs(rail - leg) - railHalfWidth - beltHalfWidth).toBeGreaterThanOrEqual(4);
    }
    // Arriving crates stop upstream, over one column; leaving ones are set down downstream, over the other, a crate
    // apart, so one waiting to come in never stands where one going out is set down.
    const belt = NET.storage.track;
    expect(belt.project(YARD.pickup)).toBeLessThan(belt.project(YARD.drop));
    expect([YARD.pickup.x, YARD.drop.x].sort((a, b) => a - b)).toEqual([...YARD.columns].sort((a, b) => a - b));
    expect(Math.abs(YARD.pickup.x - YARD.drop.x)).toBeGreaterThanOrEqual(CRATE_W);
  });
});
