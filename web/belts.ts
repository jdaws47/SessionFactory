import type { Area, Point } from './layout';

/** Crates and belt sections move at the same speed so items look carried. */
export const BELT_SPEED = 150;
export const LANE_TOP = 405;
export const LANE_BOTTOM = 475;
/** Corner radius of every belt but the main loop, and of the loop's (px). */
export const CORNER_R = 22;
export const LOOP_R = 25;
const R = CORNER_R;

export interface Pose extends Point {
  angle: number;
}

/** A directed polyline with cumulative lengths; items move from pts[0] toward the end. */
export class Track {
  readonly len: number[] = [0];
  readonly total: number;
  /** Distances where its sections meet: its junctions (set once the network is built). Empty = one section. */
  splits: number[] = [];

  constructor(
    readonly pts: Point[],
    readonly closed = false,
    /** The corners it was laid out with (before rounding): where a branch's leg meets the belt it splits off or joins. */
    readonly bends: Point[] = [],
  ) {
    const all = closed ? [...pts, pts[0]] : pts;
    for (let i = 1; i < all.length; i++) this.len.push(this.len[i - 1] + Math.hypot(all[i].x - all[i - 1].x, all[i].y - all[i - 1].y));
    this.total = this.len[this.len.length - 1];
  }

  private point(i: number): Point {
    return this.pts[i % this.pts.length];
  }

  at(s: number): Pose {
    if (this.closed) s = ((s % this.total) + this.total) % this.total;
    else s = Math.max(0, Math.min(this.total, s));
    let i = 1;
    while (i < this.len.length - 1 && this.len[i] < s) i++;
    const a = this.point(i - 1);
    const b = this.point(i);
    const seg = this.len[i] - this.len[i - 1] || 1;
    const f = (s - this.len[i - 1]) / seg;
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, angle: Math.atan2(b.y - a.y, b.x - a.x) };
  }

  /** Distance along the track of the point on it nearest to p. */
  project(p: Point): number {
    let best = { d: Infinity, s: 0 };
    for (let i = 1; i < this.len.length; i++) {
      const a = this.point(i - 1);
      const b = this.point(i);
      const seg = this.len[i] - this.len[i - 1];
      if (!seg) continue;
      const f = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / (seg * seg)));
      const d = Math.hypot(a.x + (b.x - a.x) * f - p.x, a.y + (b.y - a.y) * f - p.y);
      if (d < best.d) best = { d, s: this.len[i - 1] + f * seg };
    }
    return best.s;
  }

  /** Index of the section containing distance s. */
  sectionOf(s: number): number {
    let i = 0;
    while (i < this.splits.length && s >= this.splits[i]) i++;
    return i;
  }

  /** [start, end] distance of every section. */
  sections(): [number, number][] {
    const edges = [0, ...this.splits, this.total];
    return edges.slice(1).map((end, i) => [edges[i], end]);
  }

  /** Points travelled going forward from s0 to s1, wrapping around a closed loop. */
  between(s0: number, s1: number): Point[] {
    if (this.closed && s1 < s0) s1 += this.total;
    const out: Point[] = [this.at(s0)];
    for (let k = 0; k <= 2 * this.len.length; k++) {
      const lap = Math.floor(k / this.len.length);
      const i = k % this.len.length;
      const s = this.len[i] + lap * this.total;
      if (s > s0 && s < s1) out.push(this.point(i));
    }
    out.push(this.at(s1));
    return out;
  }
}

/**
 * Turns an orthogonal polyline into one with squircle (superellipse) corners of radius r.
 * Corner centre C, incoming direction d1, outgoing d2: P(θ) = C − d2·r·√cosθ + d1·r·√sinθ.
 */
export function rounded(points: Point[], r: number, closed = false): Point[] {
  const out: Point[] = [];
  const n = points.length;
  const unit = (a: Point, b: Point) => {
    const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (b.x - a.x) / d, y: (b.y - a.y) / d };
  };
  for (let i = 0; i < n; i++) {
    const v = points[i];
    if (!closed && (i === 0 || i === n - 1)) {
      out.push(v);
      continue;
    }
    const d1 = unit(points[(i - 1 + n) % n], v);
    const d2 = unit(v, points[(i + 1) % n]);
    const c = { x: v.x - d1.x * r + d2.x * r, y: v.y - d1.y * r + d2.y * r };
    const steps = 12;
    for (let k = 0; k <= steps; k++) {
      const th = (k / steps) * (Math.PI / 2);
      const a = Math.sqrt(Math.cos(th));
      const b = Math.sqrt(Math.sin(th));
      out.push({ x: c.x - d2.x * r * a + d1.x * r * b, y: c.y - d2.y * r * a + d1.y * r * b });
    }
  }
  return out;
}

/** An open belt along an orthogonal polyline, its corners rounded. */
function belt(points: Point[]): Track {
  return new Track(rounded(points, R), false, points.slice(1, -1));
}

export interface StubSlot {
  kind: 'stub';
  pos: Point;
  in: Track;
  out: Track;
  divergeS: number;
  mergeS: number;
}

export interface TrackSlot {
  kind: 'track';
  pos: Point;
  s: number;
}

/** A spot in a crane yard: the crane lifts crates between the belt and the spot. */
export interface CraneSlot {
  kind: 'crane';
  pos: Point;
  pickup: Point;
  drop: Point;
  pickupS: number;
  dropS: number;
}

export type Slot = StubSlot | TrackSlot | CraneSlot;

export interface ZoneNet {
  /** One-way belt from the loop, through the zone, back to the loop. */
  track: Track;
  /**
   * The dock's way out: a chute from each spot down to the return lane (joining it at `mergeS`), which runs to the loop.
   * The back spot's chute is the start of the return lane itself (mergeS 0).
   */
  exit?: { track: Track; chutes: { track: Track; mergeS: number }[] };
  slots: Slot[];
  /**
   * Places on the zone's own belt, short of its spots, where crates with no spot free wait for one (front first). A
   * spot is never shared: a crate with no spot and no place to wait rides round the loop until one frees.
   */
  waits: TrackSlot[];
  entryLoopS: number;
  exitLoopS: number;
}

/** A spot (or, past the zone's spots, a place to wait: see ZoneNet.waits). Slot -1 is riding the loop, which has none. */
export function slotAt(ref: SlotRef): Slot {
  const z = NET[ref.zone];
  return ref.slot < z.slots.length ? z.slots[ref.slot] : z.waits[ref.slot - z.slots.length];
}

/** Loop ends sit far enough in that a crate rounding the bend stays on screen (half a crate is 59px). */
export const LOOP_LEFT = 64;
export const LOOP_RIGHT = 1536;

/** The main loop runs clockwise: top lane flows right, bottom lane flows left. */
export const LOOP = new Track(
  rounded(
    [
      { x: LOOP_LEFT, y: LANE_TOP },
      { x: LOOP_RIGHT, y: LANE_TOP },
      { x: LOOP_RIGHT, y: LANE_BOTTOM },
      { x: LOOP_LEFT, y: LANE_BOTTOM },
    ],
    LOOP_R,
    true,
  ),
  true,
  [
    { x: LOOP_LEFT, y: LANE_TOP },
    { x: LOOP_RIGHT, y: LANE_TOP },
    { x: LOOP_RIGHT, y: LANE_BOTTOM },
    { x: LOOP_LEFT, y: LANE_BOTTOM },
  ],
);

/** Zone belt for a zone above the loop: in-leg on the left, out-leg on the right. */
function topZoneTrack(xIn: number, xOut: number, busY: number): Point[] {
  return [
    { x: xIn - R, y: LANE_TOP },
    { x: xIn, y: LANE_TOP },
    { x: xIn, y: busY },
    { x: xOut, y: busY },
    { x: xOut, y: LANE_TOP },
    { x: xOut + R, y: LANE_TOP },
  ];
}

/** Zone belt for a zone below the loop: in-leg on the right, out-leg on the left. */
function bottomZoneTrack(xIn: number, xOut: number, busY: number): Point[] {
  return [
    { x: xIn + R, y: LANE_BOTTOM },
    { x: xIn, y: LANE_BOTTOM },
    { x: xIn, y: busY },
    { x: xOut, y: busY },
    { x: xOut, y: LANE_BOTTOM },
    { x: xOut - R, y: LANE_BOTTOM },
  ];
}

/** Distance from a machine's centre to the belts that enter its left side and leave its right side. */
const SIDE_BELT = 90;

/**
 * An assembler spot: a branch leaves the bus, runs up (or down) beside the machine and enters it from the
 * left; the exit leaves from the right and runs back to the bus. The bus flows right.
 */
function stubSlot(track: Track, busY: number, pos: Point): StubSlot {
  const inX = pos.x - SIDE_BELT;
  const outX = pos.x + SIDE_BELT;
  const diverge = { x: inX - R, y: busY };
  const merge = { x: outX + R, y: busY };
  return {
    kind: 'stub',
    pos,
    in: belt([diverge, { x: inX, y: busY }, { x: inX, y: pos.y }, pos]),
    out: belt([pos, { x: outX, y: pos.y }, { x: outX, y: busY }, merge]),
    divergeS: track.project(diverge),
    mergeS: track.project(merge),
  };
}

/** Spacing of the places to wait along a belt, and how far they keep from a junction (a crate's reach plus its housing). */
const WAIT_GAP = 45;
const WAIT_CLEAR = 50;
/** How close another belt may come to a place to wait: a crate's width (32px, see layout.ts) and a margin. */
const WAIT_NEAR = 40;

/**
 * Places to wait on a belt, front first: back from `before` (a distance along it) to no nearer its start than `after`,
 * leaving out any where a waiting crate would touch one of the `others` belts (it would hold up crates on them).
 */
function waitsBefore(track: Track, before: number, after: number, others: Track[] = []): TrackSlot[] {
  const near = (p: Point) =>
    others.some((t) => {
      for (let s = 0; s <= t.total; s += 4) {
        const q = t.at(s);
        if (Math.abs(q.x - p.x) < WAIT_NEAR && Math.abs(q.y - p.y) < WAIT_NEAR) return true;
      }
      return false;
    });
  const out: TrackSlot[] = [];
  for (let s = before; s >= after; s -= WAIT_GAP) if (!near(track.at(s))) out.push({ kind: 'track', pos: track.at(s), s });
  return out;
}

function zone(points: Point[], makeSlots: (t: Track) => Slot[], waits = false): ZoneNet {
  const track = belt(points);
  const slots = makeSlots(track);
  // The assemblers' crates wait on the way in, ahead of the first branch off to a machine.
  const first = Math.min(...slots.map((sl) => (sl.kind === 'stub' ? sl.divergeS : Infinity)));
  return {
    track,
    slots,
    waits: waits ? waitsBefore(track, first - WAIT_CLEAR, WAIT_CLEAR, slots.flatMap((sl) => (sl.kind === 'stub' ? [sl.in, sl.out] : []))) : [],
    entryLoopS: LOOP.project(track.pts[0]),
    exitLoopS: LOOP.project(track.pts[track.pts.length - 1]),
  };
}

/**
 * Intake is a straight belt from the hopper down to the loop. It is only ever fed by the hopper
 * (crates returning to "intake" wait at the dock instead), so it has no entrance from the loop.
 */
function hopperLine(): ZoneNet {
  const corner = { x: HOPPER_DROP.x, y: LANE_TOP };
  const track = belt([HOPPER_DROP, corner, { x: HOPPER_DROP.x + R, y: LANE_TOP }]);
  const exitLoopS = LOOP.project(track.pts[track.pts.length - 1]);
  const slots = trackSlots(track, [{ x: HOPPER_DROP.x, y: 324 }]);
  return {
    track,
    slots,
    // New crates wait on the chute down from the hopper, clear of the next one coming out of it.
    waits: waitsBefore(track, slots[0].s - WAIT_GAP, HOPPER_S + WAIT_CLEAR),
    entryLoopS: exitLoopS,
    exitLoopS,
  };
}

function trackSlots(track: Track, positions: Point[]): TrackSlot[] {
  return positions.map((pos) => ({ kind: 'track', pos, s: track.project(pos) }));
}

const TOP_BUS = 220;
const TOP_ROWS = [148, 292];
/** Three columns of two assemblers: six is plenty, and it leaves the hall's right side for storage. */
export const MACHINE_COLUMNS = [450, 675, 900];

export const HOPPER_DROP: Point = { x: 145, y: 220 };
/** Where crates come out of the hopper onto the intake belt (the start of it). */
export const HOPPER_S = 0;
/** Far enough from the return lane's climb that the entrance's turn down in front of the front spot joins the lane on a straight. */
export const DOCK_FRONT_X = 325;
export const DOCK_Y = 585;
/** The return lane runs under the queue at this height, just clear of the crates above it. */
export const RETURN_Y = 665;
/** Just past the back spot's crate, with room for the entrance to bend down from the loop. */
export const DOCK_IN_X = 1130;
export const DOCK_OUT_X = 111;
/**
 * Spot to spot. Each crate sits centred between the splitters either side of it; a leaving crate drives forward until
 * it is over the splitter ahead (half a spot on) and turns down there, still clear of the crate parked in front: at
 * least the interlocking's reach (a crate's width plus half a belt cell, 36px) apart. Half a spot also keeps a parked
 * crate clear of the junction housings either side of it.
 */
const DOCK_SPACING = 90;
/** As many spots as fit between the front spot and the entrance's turn down from the loop. */
const DOCK_SPOTS = Math.floor((DOCK_IN_X - 85 - DOCK_FRONT_X) / DOCK_SPACING) + 1;
/** How far ahead of its spot a spot's splitter (and chute) sits: halfway to the next spot. */
const CHUTE_AHEAD = DOCK_SPACING / 2;

/**
 * The loading dock is conveyors only. The entrance runs down from the loop and along the queue, ending at the front
 * spot; crates only ever move up it. In the gap ahead of every spot a splitter sends a chute down to the return lane,
 * which runs under the queue and climbs back to the loop. A crate leaves from its spot by moving forward into the
 * splitter and down its chute; crates moving up to fill a spot roll straight past the splitters.
 */
function dockLine(): ZoneNet {
  const spotsAt = Array.from({ length: DOCK_SPOTS }, (_, i) => ({ x: DOCK_FRONT_X + i * DOCK_SPACING, y: DOCK_Y }));
  const front = spotsAt[0];
  // The entrance carries on past the front spot and turns down half a spot in front of it, the same distance as
  // every other spot's splitter, then joins the return lane: that turn is the front spot's way out.
  const turn = front.x - CHUTE_AHEAD;
  const entrance = belt([
    { x: DOCK_IN_X + R, y: LANE_BOTTOM },
    { x: DOCK_IN_X, y: LANE_BOTTOM },
    { x: DOCK_IN_X, y: DOCK_Y },
    { x: turn, y: DOCK_Y },
    { x: turn, y: RETURN_Y },
    { x: turn - R, y: RETURN_Y },
  ]);
  const slots = trackSlots(entrance, spotsAt);
  const backAt = spotsAt.length - 1;
  const back = spotsAt[backAt];
  // The back spot's chute is where the return lane starts: one belt from the splitter ahead of the back spot, down,
  // along under the queue and up to the loop. Like every chute it leaves the entrance at its splitter, so the entrance
  // runs as one belt up to there.
  const lane = belt([
    { x: back.x - CHUTE_AHEAD + R, y: DOCK_Y },
    { x: back.x - CHUTE_AHEAD, y: DOCK_Y },
    { x: back.x - CHUTE_AHEAD, y: RETURN_Y },
    { x: DOCK_OUT_X, y: RETURN_Y },
    { x: DOCK_OUT_X, y: LANE_BOTTOM },
    { x: DOCK_OUT_X - R, y: LANE_BOTTOM },
  ]);
  // The spots in between have their own chutes: down from the splitter ahead of the spot onto the return lane.
  const chutes = spotsAt.map((p, i) => {
    if (i === 0) return { track: entrance, mergeS: lane.project(entrance.pts[entrance.pts.length - 1]) };
    if (i === backAt) return { track: lane, mergeS: 0 };
    const down = p.x - CHUTE_AHEAD;
    const merge = { x: down - R, y: RETURN_Y };
    return { track: belt([{ x: down + R, y: DOCK_Y }, { x: down, y: DOCK_Y }, { x: down, y: RETURN_Y }, merge]), mergeS: lane.project(merge) };
  });
  return {
    track: entrance,
    exit: { track: lane, chutes },
    slots,
    waits: [],
    entryLoopS: LOOP.project(entrance.pts[0]),
    exitLoopS: LOOP.project(lane.pts[lane.pts.length - 1]),
  };
}

/**
 * Freight station: the belt runs across the upper platform with its stop dead centre; a small magnetic
 * crane drops crates into the tube's mouth below (and catches them as they shoot back out).
 */
export const FREIGHT = {
  busY: 582,
  /** Rightmost on the bottom row, so the tube can run straight out to the warehouse. */
  inX: 1483,
  outX: 1329,
  transfer: { x: 1406, y: 582 },
  /** The tube's mouth, an upturned elbow (see tube.ts). */
  mouth: { x: 1406, y: 676 },
  /** Rails span the whole platform, just outside the belt legs, like the storage crane's. */
  rails: { left: 1294, right: 1518, top: 552, bottom: 726 },
  home: { x: 1406, y: 629 },
  /** The jib crane's post, left of the transfer point and the mouth: its hook swings round it. */
  post: { x: 1335, y: 630 },
};

/** Storage yard: belt along the top, crane field below. */
export const YARD = {
  /** Above the loop, in the top-right of the hall: its belt runs 75px above the loop's top lane, the yard above it. */
  busY: 330,
  /** The yard belt's legs sit symmetrically about the yard centre (1275); its belt runs left to right. */
  inX: 1150,
  outX: 1400,
  /**
   * Two transfer points over the yard's columns: arriving crates stop at the pickup (upstream) to be lifted in;
   * leaving crates are set down at the drop (downstream), so one coming in never stands where one going out lands.
   */
  pickup: { x: 1212, y: 330 },
  drop: { x: 1338, y: 330 },
  columns: [1212, 1338],
  rows: [254, 180, 106],
  /** Rails stand outside the belt's legs, with clear space between them and any crate in the yard. */
  rails: { left: 1115, right: 1435, top: 70, bottom: 346 },
  /** Where the crane parks between jobs: between the belt and the first row, over the transfer points. */
  home: { x: 1275, y: 292 },
  /** The jib crane's post, in the middle of the yard between its columns: its hook swings round it. */
  post: { x: 1275, y: 217 },
};

function freightStation(track: Track): CraneSlot[] {
  const s = track.project(FREIGHT.transfer);
  return [{ kind: 'crane', pos: FREIGHT.mouth, pickup: FREIGHT.transfer, drop: FREIGHT.transfer, pickupS: s, dropS: s }];
}

function craneYard(track: Track): CraneSlot[] {
  const pickupS = track.project(YARD.pickup);
  const dropS = track.project(YARD.drop);
  return YARD.rows.flatMap((y) => YARD.columns.map((x) => ({ kind: 'crane' as const, pos: { x, y }, pickup: YARD.pickup, drop: YARD.drop, pickupS, dropS })));
}

export const NET: Record<Area, ZoneNet> = {
  intake: hopperLine(),
  working: zone(topZoneTrack(310, 1040, TOP_BUS), (t) => TOP_ROWS.flatMap((y) => MACHINE_COLUMNS.map((x) => stubSlot(t, TOP_BUS, { x, y }))), true),
  freight: zone(bottomZoneTrack(FREIGHT.inX, FREIGHT.outX, FREIGHT.busY), freightStation),
  dock: dockLine(),
  storage: zone(topZoneTrack(YARD.inX, YARD.outX, YARD.busY), craneYard),
};


/** Draw order: slot branches under zone belts, zone belts under the main loop; a belt is drawn under the belt it merges into. */
export const ALL_TRACKS: Track[] = [
  ...Object.values(NET).flatMap((z) => z.slots.flatMap((s) => (s.kind === 'stub' ? [s.in, s.out] : []))),
  ...Object.values(NET).flatMap((z) => (z.exit ? z.exit.chutes.map((c) => c.track).filter((t) => t !== z.exit!.track && t !== z.track) : [])),
  ...Object.values(NET).map((z) => z.track),
  // The dock's return lane after its entrance, which ends on it.
  ...Object.values(NET).flatMap((z) => (z.exit ? [z.exit.track] : [])),
  LOOP,
];

/**
 * Where belts meet: one point on a belt that runs on through it, with the belts that branch there. A belt is one-way
 * and never crosses another: it can only start partway along another belt (splitting off, where crates turn onto it)
 * or end partway along one (merging, where they join it). A junction takes up to four belts: the main belt in and out,
 * and a branch on either side. Found from the network itself, so every such point is one.
 */
export interface Junction {
  /** The belt that runs on through the junction. */
  main: Track;
  /** The belts that start (split off) or end (merge) there: one, or one on each side of the main belt. */
  branches: { kind: 'splitter' | 'merger'; track: Track }[];
  /** Where the branches' legs meet the main belt (the corner of their turn), where the block is drawn. */
  at: Point;
}

/** Whether a point lies on a track partway along it (not at either end). */
function partwayAlong(p: Point, t: Track): boolean {
  const s = t.project(p);
  const q = t.at(s);
  return Math.hypot(q.x - p.x, q.y - p.y) < 1 && (t.closed || (s > 1 && s < t.total - 1));
}

function findJunctions(tracks: Track[]): Junction[] {
  const out: Junction[] = [];
  const add = (main: Track, at: Point, branch: Junction['branches'][number]) => {
    const j = out.find((k) => k.main === main && Math.hypot(k.at.x - at.x, k.at.y - at.y) < 1);
    if (j) j.branches.push(branch);
    else out.push({ main, at, branches: [branch] });
  };
  for (const track of tracks) {
    for (const main of tracks) {
      if (main === track) continue;
      const pts = track.pts;
      // The block stands at the branch's first corner (where its leg leaves the main belt) or its last (where it joins).
      if (partwayAlong(pts[0], main)) add(main, track.bends[0] ?? pts[0], { kind: 'splitter', track });
      if (partwayAlong(pts[pts.length - 1], main)) add(main, track.bends[track.bends.length - 1] ?? pts[pts.length - 1], { kind: 'merger', track });
    }
  }
  return out;
}

export const JUNCTIONS: Junction[] = findJunctions(ALL_TRACKS);

// Every belt is cut into sections at its junctions, and only there: a section runs or stands still as one.
for (const t of ALL_TRACKS) {
  const at = JUNCTIONS.filter((j) => j.main === t).map((j) => Math.round(t.project(j.at) * 2) / 2);
  t.splits = [...new Set(at)].filter((s) => t.closed || (s > 1 && s < t.total - 1)).sort((a, b) => a - b);
}

/** A point on a crate's route, tagged with the belt carrying it there (none for slots and the hopper drop). */
export interface Waypoint extends Point {
  track?: Track;
  /** The crate does not move itself to this point: it waits for this zone's crane to carry it. */
  crane?: Area;
}

function on(track: Track, pts: Point[]): Waypoint[] {
  return pts.map((p) => ({ x: p.x, y: p.y, track }));
}

/** A full lap of the loop from distance s along it, for a crate with nowhere to go yet. */
function lap(s: number): Waypoint[] {
  return on(LOOP, LOOP.between(s, s + LOOP.total));
}

/** From the loop at distance s on to a slot, or (slot -1) round the loop. */
function loopTo(s: number, to: SlotRef): Waypoint[] {
  return to.slot < 0 ? lap(s) : [...on(LOOP, LOOP.between(s, NET[to.zone].entryLoopS)), ...arrive(to.zone, to.slot)];
}

function leave(zoneName: Area, slot: number): Waypoint[] {
  const z = NET[zoneName];
  const s = slotAt({ zone: zoneName, slot });
  // Out of the dock: down its spot's chute and along the return lane.
  if (z.exit) return downChute(slot);
  if (s.kind === 'stub') return [s.pos, ...on(s.out, s.out.pts), ...on(z.track, z.track.between(s.mergeS, z.track.total))];
  if (s.kind === 'crane') return [s.pos, { ...s.drop, crane: zoneName }, ...on(z.track, z.track.between(s.dropS, z.track.total))];
  return on(z.track, z.track.between(s.s, z.track.total));
}

function arrive(zoneName: Area, slot: number): Waypoint[] {
  const z = NET[zoneName];
  const s = slotAt({ zone: zoneName, slot });
  if (s.kind === 'stub') return [...on(z.track, z.track.between(0, s.divergeS)), ...on(s.in, s.in.pts), s.pos];
  if (s.kind === 'crane') return [...on(z.track, z.track.between(0, s.pickupS)), s.pickup, { ...s.pos, crane: zoneName }];
  return [...on(z.track, z.track.between(0, s.s)), s.pos];
}

/** From a dock spot down its chute and along the return lane back to the loop. */
function downChute(slot: number): Waypoint[] {
  const { track: lane, chutes } = NET.dock.exit!;
  const chute = chutes[slot];
  const entrance = NET.dock.track;
  const from = (NET.dock.slots[slot] as TrackSlot).s;
  // The front spot's way out is the entrance carrying on from it.
  if (chute.track === entrance) return [...on(entrance, entrance.between(from, entrance.total)), ...on(lane, lane.between(chute.mergeS, lane.total))];
  // Any other spot rides the entrance up to its splitter, then down its chute.
  const ride = on(entrance, entrance.between(from, entrance.project(chute.track.pts[0])));
  if (chute.track === lane) return [...ride, ...on(lane, lane.pts)];
  return [...ride, ...on(chute.track, chute.track.pts), ...on(lane, lane.between(chute.mergeS, lane.total))];
}

/**
 * Route for a crate riding up the dock's entrance (at distance `s` along it) that leaves the dock: on up to the next
 * splitter ahead of it (or the end of the entrance), down that chute, along the return lane and round to `to`.
 */
export function leaveDockFrom(s: number, to: SlotRef): Waypoint[] {
  const z = NET.dock;
  const { track: lane, chutes } = z.exit!;
  // Where each chute leaves the entrance: at its splitter (the front chute's is the entrance's end).
  const turns = chutes.map((c) => ({ chute: c, at: c.track === z.track ? z.track.total : z.track.project(c.track.pts[0]) }));
  const next = turns.filter((t) => t.at >= s - 1).sort((a, b) => a.at - b.at)[0];
  const chute = next.chute.track;
  const rest = chute === lane ? on(lane, lane.pts) : [...(chute === z.track ? [] : on(chute, chute.pts)), ...on(lane, lane.between(next.chute.mergeS, lane.total))];
  return [...on(z.track, z.track.between(s, next.at)), ...rest, ...loopTo(z.exitLoopS, to)];
}

export interface SlotRef {
  zone: Area;
  slot: number;
}

/**
 * Belt path between two slots. Moving forward along the same zone belt stays on it; anything else goes
 * round the loop. `lap` forces the trip round the loop even back to the same spot (clearing the way out).
 */
export function travel(from: SlotRef, to: SlotRef, roundLoop = false): Waypoint[] {
  const a = slotAt(from);
  if (to.slot < 0) return [...leave(from.zone, from.slot), ...lap(NET[from.zone].exitLoopS)];
  const b = slotAt(to);
  const track = NET[to.zone].track;
  if (from.zone === to.zone && from.slot === to.slot && !roundLoop) return [b.pos];
  if (from.zone === to.zone && a.kind === 'crane' && b.kind === 'crane') return [a.pos, { ...b.pos, crane: to.zone }];
  if (from.zone === to.zone && a.kind === 'track' && b.kind === 'track' && b.s >= a.s && !roundLoop) {
    return [...on(track, track.between(a.s, b.s)), b.pos];
  }
  // From a place to wait on to a spot along the same belt.
  if (from.zone === to.zone && a.kind === 'track' && b.kind === 'stub' && b.divergeS >= a.s && !roundLoop) {
    return [...on(track, track.between(a.s, b.divergeS)), ...on(b.in, b.in.pts), b.pos];
  }
  return [...leave(from.zone, from.slot), ...loopTo(NET[from.zone].exitLoopS, to)];
}

/**
 * Route that carries on along a zone's belt from distance s to a slot: straight to it when it is further along the same
 * belt, otherwise out onto the loop and round to it.
 */
export function onwardFrom(zoneName: Area, s: number, to: SlotRef): Waypoint[] {
  const z = NET[zoneName];
  const b = to.zone === zoneName && to.slot >= 0 ? slotAt(to) : undefined;
  if (b?.kind === 'stub' && b.divergeS >= s) return [...on(z.track, z.track.between(s, b.divergeS)), ...on(b.in, b.in.pts), b.pos];
  if (b?.kind === 'track' && b.s >= s && !z.exit) return [...on(z.track, z.track.between(s, b.s)), b.pos];
  return [...on(z.track, z.track.between(s, z.track.total)), ...loopTo(z.exitLoopS, to)];
}

/** Route from a point on the main loop (distance loopS) to a slot: used to turn a crate round before it enters a zone. */
export function fromLoop(loopS: number, to: SlotRef): Waypoint[] {
  return loopTo(loopS, to);
}

/** Path for a brand-new crate dropped from the hopper onto the intake belt. */
export function fromHopper(to: SlotRef): Waypoint[] {
  const intake = NET.intake;
  const b = to.slot < 0 ? undefined : slotAt(to);
  if (to.zone === 'intake' && b?.kind === 'track' && b.s >= HOPPER_S) return [HOPPER_DROP, ...on(intake.track, intake.track.between(HOPPER_S, b.s)), b.pos];
  return [HOPPER_DROP, ...on(intake.track, intake.track.between(HOPPER_S, intake.track.total)), ...loopTo(intake.exitLoopS, to)];
}
