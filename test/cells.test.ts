import { describe, expect, it } from 'vitest';
import { JUNCTIONS, LOOP } from '../web/belts';
import { CELL, CELLS, CONFLICTS, SAFE, cellAt } from '../web/cells';
import { CRATE_H, CRATE_W } from '../web/layout';

describe('belt interlocking', () => {
  it('cells that do not conflict never hold crates that touch, with them up to half a cell further together', () => {
    // Crates passing close by are let off 3px a side, as the footprint trims them.
    const touch = (dx: number, dy: number) => Math.abs(dx) < CRATE_W - 6 && Math.abs(dy) < CRATE_H - 6;
    const slack = [-CELL / 4, 0, CELL / 4];
    const conflicts = CONFLICTS.map((l) => new Set(l));
    for (let a = 0; a < CELLS.length; a++) {
      for (let b = a; b < CELLS.length; b++) {
        if (conflicts[a].has(b)) continue;
        const pa = CELLS[a];
        const pb = CELLS[b];
        if (Math.abs(pa.x - pb.x) > CRATE_W + CELL || Math.abs(pa.y - pb.y) > CRATE_H + CELL) continue;
        for (const da of slack) for (const db of slack) {
          const qa = pa.track.at(pa.s + da);
          const qb = pb.track.at(pb.s + db);
          expect(touch(qa.x - qb.x, qa.y - qb.y), `cells ${a} and ${b}`).toBe(false);
        }
      }
    }
  });

  it('conflicts go both ways, and a cell conflicts with itself', () => {
    const conflicts = CONFLICTS.map((l) => new Set(l));
    conflicts.forEach((set, a) => {
      expect(set.has(a)).toBe(true);
      for (const b of set) expect(conflicts[b].has(a)).toBe(true);
    });
  });

  it('a crate waiting to merge waits clear of the belt it joins: the last cell before every merger is not safe', () => {
    for (const b of JUNCTIONS.flatMap((j) => j.branches.filter((k) => k.kind === 'merger'))) expect(SAFE[cellAt(b.track, b.track.total - CELL)]).toBe(false);
  });

  it('a crate can stop on the loop away from its junctions', () => {
    expect(SAFE[cellAt(LOOP, LOOP.total / 2)]).toBe(true);
  });
});
