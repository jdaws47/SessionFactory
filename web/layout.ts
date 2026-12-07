import type { Zone } from '../src/shared/types';
import { DOCK_FRONT_X, FREIGHT, LANE_BOTTOM, LANE_TOP, NET, type Track, YARD } from './belts';

/** Places on the floor. Sessions waiting on you stay in their assembler (it jams), so 'alert' has no area. */
export type Area = Exclude<Zone, 'alert'> | 'freight';

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AreaDef extends Rect {
  title: string;
  subtitle: string;
}

export const W = 1600;
export const H = 900;
export const CRATE_W = 32;
export const CRATE_H = 32;



/** The hopper stands over the start of the intake belt: new crates drop out of it onto the belt (belts.HOPPER_DROP). */
export const HOPPER: Rect = { x: 113, y: 150, w: 64, h: 64 };
export const MACHINE_W = 112;
export const MACHINE_H = 64;
/** The operator stands below the dock's return lane, under the front spot (clear of the entrance's turn down). */
export const OPERATOR: Point = { x: DOCK_FRONT_X, y: 742 };

export function inRect(p: Point, r: Rect): boolean {
  return p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h;
}

const TITLES: Record<Area, { title: string; subtitle: string }> = {
  intake: { title: 'INTAKE', subtitle: '' },
  working: { title: 'ASSEMBLY HALL', subtitle: '' },
  freight: { title: 'FREIGHT', subtitle: '' },
  dock: { title: 'LOADING DOCK', subtitle: '' },
  storage: { title: 'STORAGE', subtitle: '' },
};

const PAD = 14;
const HEADER = 34;
const BELT_HALF = 15;
/** Belt points this far from the loop count as inside a platform; the legs that reach the loop stay outside. */
const LEG_CLEARANCE = 80;

function around(p: Point, halfW: number, halfH: number): Rect {
  return { x: p.x - halfW, y: p.y - halfH, w: halfW * 2, h: halfH * 2 };
}

function bounds(rects: Rect[]): Rect {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.w));
  const bottom = Math.max(...rects.map((r) => r.y + r.h));
  return { x, y, w: right - x, h: bottom - y };
}

function beltInside(track: Track, above: boolean): Rect[] {
  return track.pts.filter((p) => (above ? p.y <= LANE_TOP - LEG_CLEARANCE : p.y >= LANE_BOTTOM + LEG_CLEARANCE)).map((p) => around(p, BELT_HALF, BELT_HALF));
}

/** Everything drawn in each area (crates at their spots, machines, signs, cranes, props), as rectangles. */
function contents(area: Area): Rect[] {
  const z = NET[area];
  const above = area === 'intake' || area === 'working' || area === 'storage';
  const crates = z.slots.map((s) => around(s.pos, CRATE_W / 2, CRATE_H / 2));
  const belts = [...beltInside(z.track, above), ...z.slots.flatMap((s) => (s.kind === 'stub' ? [...beltInside(s.in, above), ...beltInside(s.out, above)] : []))];
  switch (area) {
    case 'intake':
      // The raised hopper with its legs, and room round it for the platform's title.
      return [...crates, ...belts, { x: HOPPER.x - 28, y: HOPPER.y - 42, w: HOPPER.w + 56, h: HOPPER.h + 42 }];
    case 'working':
      return [
        ...belts,
        // Machine housing with its smokestack, and the tool sign on the side away from the bus.
        ...z.slots.map((s) => ({ x: s.pos.x - MACHINE_W / 2, y: s.pos.y - MACHINE_H / 2 - 22, w: MACHINE_W, h: MACHINE_H + 44 })),
      ];
    case 'dock':
      return [
        ...crates.map((r) => ({ ...r, y: r.y - 12, h: r.h + 12 })),
        ...belts,
        ...(z.exit ? [z.exit.track, ...z.exit.chutes.map((c) => c.track)].flatMap((t) => beltInside(t, false)) : []),
        // Crates riding the return lane.
        ...(z.exit ? [around({ x: z.exit.track.pts[0].x, y: z.exit.track.pts[0].y }, CRATE_W / 2, CRATE_H / 2)] : []),
        // Operator, workbench, retro computer and mug.
        { x: OPERATOR.x - 12, y: OPERATOR.y - 33, w: 112, h: 57 },
      ];
    case 'storage':
      return [...crates, ...belts, { x: YARD.rails.left - 4, y: YARD.rails.top - 6, w: YARD.rails.right - YARD.rails.left + 8, h: YARD.rails.bottom - YARD.rails.top + 12 }];
    case 'freight':
      return [
        ...belts,
        { x: FREIGHT.rails.left - 4, y: FREIGHT.rails.top - 6, w: FREIGHT.rails.right - FREIGHT.rails.left + 8, h: FREIGHT.rails.bottom - FREIGHT.rails.top + 12 },
        // The tube's mouth and the tube running out of it.
        { x: FREIGHT.mouth.x - 108, y: FREIGHT.mouth.y - 22, w: 216, h: 76 },
        // Floor beyond the tube, where the station's title can be seen.
        { x: FREIGHT.rails.left, y: FREIGHT.mouth.y + 54, w: FREIGHT.rails.right - FREIGHT.rails.left, h: 30 },
      ];
  }
}

const SIZED = Object.fromEntries(
  (Object.keys(TITLES) as Area[]).map((area) => {
    const b = bounds(contents(area));
    return [area, { ...TITLES[area], x: b.x - PAD, y: b.y - PAD - HEADER, w: b.w + PAD * 2, h: b.h + PAD * 2 + HEADER }];
  }),
) as Record<Area, AreaDef>;
const ABOVE: Area[] = ['intake', 'working', 'storage'];
const BELOW: Area[] = ['freight', 'dock'];
const TOP_EDGE = Math.max(...ABOVE.map((a) => SIZED[a].y + SIZED[a].h));
const BOTTOM_EDGE = Math.min(...BELOW.map((a) => SIZED[a].y));

/**
 * Platforms size themselves to their contents, plus padding and a header strip for the title, then stretch so the
 * edges facing the main loop line up on each side.
 */
export const AREAS: Record<Area, AreaDef> = Object.fromEntries(
  (Object.keys(SIZED) as Area[]).map((area) => {
    const a = SIZED[area];
    if (ABOVE.includes(area)) return [area, { ...a, h: TOP_EDGE - a.y }];
    return [area, { ...a, y: BOTTOM_EDGE, h: a.y + a.h - BOTTOM_EDGE }];
  }),
) as Record<Area, AreaDef>;
