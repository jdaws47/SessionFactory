import { CRATE_H, CRATE_W, type Point, W } from './layout';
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
/** Parks top-left in its own lane above the first row, the lift (30px tall) out along the arm clear of the crane's post. */
const HOME = { x: TRACK.left + SUPPORT.hw, y: TRACK.back + SUPPORT.hd + 16 };
const COLS = 20;
const ROWS = 14;
/**
 * The field fills what the lift reaches, between the supports' ends of travel, centred between the two tracks: as
 * deep as fits below the parking lane at the back, and as far in from the front.
 */
const MID = (TRACK.back + TRACK.front) / 2;
const FIELD_HALF = Math.min(MID - (HOME.y + 15), TRACK.front - SUPPORT.hd - 4 - MID);
const FIELD = { x: TRACK.left + SUPPORT.hw, y: MID - FIELD_HALF, right: TRACK.right - SUPPORT.hw, bottom: MID + FIELD_HALF };
export const STACKS = {
  platform: PLATFORM,
  track: TRACK,
  support: SUPPORT,
  home: HOME,
  /** Spots over the tube are left out (see SPOTS). */
  field: { x: FIELD.x, y: FIELD.y, cols: COLS, rows: ROWS, cw: (FIELD.right - FIELD.x) / COLS, ch: (FIELD.bottom - FIELD.y) / ROWS },
};

/** The tube, from the platform's edge to its mouth, which crate spots keep clear of. */
const TUBE_FOOTPRINT = { x: PLATFORM.x, y: TUBE.mouths.warehouse.y - 40, w: TUBE.mouths.warehouse.x + 40 - PLATFORM.x, h: 80 };

function gridCentre(col: number, row: number): Point {
  const f = STACKS.field;
  return { x: f.x + col * f.cw + f.cw / 2, y: f.y + row * f.ch + f.ch / 2 };
}

/**
 * Every usable crate spot, filled from the back of the warehouse (its right end, away from the tube) forward: column by
 * column from the right, each column from the wall side. Spots on the tube are skipped.
 */
export const SPOTS: Point[] = Array.from({ length: STACKS.field.cols * STACKS.field.rows }, (_, i) =>
  gridCentre(STACKS.field.cols - 1 - Math.floor(i / STACKS.field.rows), i % STACKS.field.rows),
).filter((c) => {
  const t = TUBE_FOOTPRINT;
  const hw = CRATE_W / 2 + 4;
  const hh = CRATE_H / 2 + 4;
  return c.x + hw < t.x || c.x - hw > t.x + t.w || c.y + hh < t.y || c.y - hh > t.y + t.h;
});

export function stackCentre(index: number): Point {
  return SPOTS[Math.min(index, SPOTS.length - 1)];
}
