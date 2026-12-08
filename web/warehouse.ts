import { type Point, W } from './layout';
import { TUBE } from './tube';

/** The world is two screens wide: the factory, and the warehouse to its right. */
export const WAREHOUSE_X = W;
export const WORLD_W = W * 2;

/** Warehouse floor: a crane on tracks over a field of crate spots; once every spot is taken, crates pile up on them. */
const PLATFORM = { x: WAREHOUSE_X + 60, y: 40, w: W - 100, h: 830 };
/**
 * The crane runs on two tracks the full width of the platform, along its back and front edges, its arm spanning the
 * field between a support on each: it reaches every spot (and the tube's mouth) without swinging. The tracks are inset
 * from the platform's edges, so the supports stand on the floor with room to spare round them.
 */
const MARGIN = { side: 44, edge: 50 };
const TRACK = { left: PLATFORM.x + MARGIN.side, right: PLATFORM.x + PLATFORM.w - MARGIN.side, back: PLATFORM.y + MARGIN.edge, front: PLATFORM.y + PLATFORM.h - MARGIN.edge };
/** Half a support's footprint, floor px (the kit crane's base at the scale world3d draws it). */
const SUPPORT = { hw: 44, hd: 24 };
/** Parks top-left in its own lane above the first row, the lift out along the arm clear of the crane's post. */
const HOME = { x: TRACK.left + SUPPORT.hw, y: TRACK.back + 53 };
const COLS = 10;
const ROWS = 10;
/** The field fills what the lift reaches: between the supports' ends of travel, and from below the parking lane to the front support. */
const FIELD = { x: TRACK.left + SUPPORT.hw, y: HOME.y + 27, right: TRACK.right - SUPPORT.hw, bottom: TRACK.front - SUPPORT.hd - 4 };
export const STACKS = {
  platform: PLATFORM,
  track: TRACK,
  support: SUPPORT,
  home: HOME,
  /** Spots over the tube are left out (see SPOTS). */
  field: { x: FIELD.x, y: FIELD.y, cols: COLS, rows: ROWS, cw: (FIELD.right - FIELD.x) / COLS, ch: (FIELD.bottom - FIELD.y) / ROWS },
  /** Piles stand straight up in the 3D view, so a crate's floor spot is its stack's at every level; shown up to 4 high. */
  lift: 0,
  shownLevels: 4,
};

/** The tube, from the platform's edge to its mouth, which crate spots keep clear of. */
const TUBE_FOOTPRINT = { x: PLATFORM.x, y: TUBE.mouths.warehouse.y - 40, w: TUBE.mouths.warehouse.x + 40 - PLATFORM.x, h: 80 };

function gridCentre(col: number, row: number): Point {
  const f = STACKS.field;
  return { x: f.x + col * f.cw + f.cw / 2, y: f.y + row * f.ch + f.ch / 2 };
}

/** Every usable crate spot, column by column from the tube's side; spots that would sit on the tube are skipped. */
export const SPOTS: Point[] = Array.from({ length: STACKS.field.cols * STACKS.field.rows }, (_, i) =>
  gridCentre(Math.floor(i / STACKS.field.rows), i % STACKS.field.rows),
).filter((c) => {
  const t = TUBE_FOOTPRINT;
  return c.x + 59 < t.x || c.x - 59 > t.x + t.w || c.y + 28 < t.y || c.y - 28 > t.y + t.h;
});

export function stackCentre(index: number): Point {
  return SPOTS[Math.min(index, SPOTS.length - 1)];
}

/** Where a crate at a given level of a stack sits. */
export function stackSpot(index: number, level: number): Point {
  const c = stackCentre(index);
  const k = Math.min(level, STACKS.shownLevels - 1) * STACKS.lift;
  return { x: c.x - k, y: c.y - k };
}

/**
 * Stacks of crates, one per spot. A crate goes on the spot the server placed it on (or, without one, on the lowest
 * stack, nearest the tube first); taking a crate out lets the ones above settle.
 */
export class Stacks {
  readonly stacks: string[][] = Array.from({ length: SPOTS.length }, () => []);

  /** Puts a crate on the spot the server placed it on (or the first free one if it has no placement yet). */
  place(id: string, spot?: number): { index: number; level: number } {
    const found = this.where(id);
    if (found && (spot === undefined || found.index === spot)) return found;
    if (found) this.remove(id);
    const lowest = Math.min(...this.stacks.map((s) => s.length));
    let index = spot ?? this.stacks.findIndex((s) => s.length === lowest);
    if (index < 0 || index >= this.stacks.length) index = this.stacks.length - 1;
    this.stacks[index].push(id);
    return { index, level: this.stacks[index].length - 1 };
  }

  remove(id: string): void {
    for (const s of this.stacks) {
      const i = s.indexOf(id);
      if (i >= 0) s.splice(i, 1);
    }
  }

  where(id: string): { index: number; level: number } | undefined {
    for (let index = 0; index < this.stacks.length; index++) {
      const level = this.stacks[index].indexOf(id);
      if (level >= 0) return { index, level };
    }
    return undefined;
  }

  spotOf(id: string): Point | undefined {
    const w = this.where(id);
    return w ? stackSpot(w.index, w.level) : undefined;
  }
}
