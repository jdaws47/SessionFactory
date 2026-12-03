/**
 * Canvas painting for the factory and warehouse: the palette, small drawing helpers, and painters for scenery,
 * belts, machines, cranes and the operator. Everything here draws from its arguments only and keeps no scene state.
 */
import { AWAITING_REPLY, type CrateView } from '../src/shared/types';
import { ALL_TRACKS, JUNCTIONS, type Track } from './belts';
import { AREAS, type Area, H, MACHINE_H, MACHINE_W, OPERATOR, type Point, TRAIN_Y, W } from './layout';
import type { Crane } from './crane';
import { STACKS, TRAIN, WAREHOUSE_X } from './warehouse';
import { squirclePath } from './shapes';
import { fillTiles, T, tile, tileAt, TILES } from './sprites';

export const C = {
  floorTop: '#1d1915',
  floorBottom: '#120f0d',
  concrete: '#2b2d31',
  concreteSeam: '#25272b',
  concreteEdge: '#3d4047',
  orange: '#f28c28',
  orangeDark: '#b45f13',
  amber: '#f6b545',
  text: '#ece4d8',
  dim: '#9b9286',
  rail: '#4a4e55',
  railLight: '#5f646c',
  beltSurface: '#141517',
  section: '#34363c',
  machineTop: '#565c66',
  machineBottom: '#30343a',
  alert: '#ef4444',
  awaiting: '#facc15',
  ship: '#34d399',
  plant: '#2f7466',
  plantTip: '#62d1b2',
  rock: '#2c2723',
};

/** Tiny Factory's own colours: the dark outline every sprite has, and light card stock for tags and plates. */
export const PIXEL = {
  outline: '#3a2a35',
  card: '#ebe3d3',
  dark: '#2b2230',
  ink: '#2b2230',
  inkDim: '#7a6a70',
  steel: '#8b9bb4',
  steelLight: '#c0cbdc',
};

export const TAG_FONT = '700 10px ui-monospace, monospace';

/** A flat pixel plate with the sheet's 2px dark outline. */
export function pixelPlate(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, fill: string): void {
  ctx.fillStyle = PIXEL.outline;
  ctx.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
  ctx.fillStyle = fill;
  ctx.fillRect(Math.round(x) + 2, Math.round(y) + 2, Math.round(w) - 4, Math.round(h) - 4);
}

/** A 2px square outline (hover, selection, a crane's grip). */
export function outline(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, color: string): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = 2;
  ctx.strokeRect(Math.round(x) + 1, Math.round(y) + 1, Math.round(w) - 2, Math.round(h) - 2);
}

/** Squircle radii: crates stay soft; everything else is only gently rounded. */
export const RADIUS = { crate: 14, small: 4, medium: 7, large: 12 };
/** Stable colour per crate (sessions roam across repos, so the directory is no use for this). */
export function crateColor(id: string, light = 52): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h}, 50%, ${light}%)`;
}

export function minutes(ms: number): string {
  const m = Math.floor(ms / 60000);
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h${m % 60 ? `${m % 60}m` : ''}` : `${Math.floor(h / 24)}d`;
}

export function short(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** Splits text into at most `lines` lines that fit `width`, ellipsising the last. */
export function wrap(ctx: CanvasRenderingContext2D, text: string, width: number, lines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let line = '';
  for (let i = 0; i < words.length; i++) {
    const next = line ? `${line} ${words[i]}` : words[i];
    if (ctx.measureText(next).width <= width) {
      line = next;
      continue;
    }
    if (line) out.push(line);
    line = words[i];
    if (out.length === lines - 1) {
      line = words.slice(i).join(' ');
      break;
    }
  }
  if (line) out.push(line);
  return out.slice(0, lines).map((l, i, arr) => {
    if (i < arr.length - 1 || ctx.measureText(l).width <= width) return l;
    let cut = l;
    while (cut.length > 1 && ctx.measureText(`${cut}…`).width > width) cut = cut.slice(0, -1);
    return `${cut}…`;
  });
}

/** Deterministic pseudo-random numbers so scenery stays put between reloads. */
export function seeded(seed: number): () => number {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
}

export function fillSquircle(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string | CanvasGradient): void {
  squirclePath(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
}

export function strokeTrack(ctx: CanvasRenderingContext2D, track: Track): void {
  ctx.beginPath();
  track.pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
  if (track.closed) ctx.closePath();
  ctx.stroke();
}

export const trackIds = new Map<Track, number>(ALL_TRACKS.map((t, i) => [t, i]));

export function sectionKey(track: Track, section: number): string {
  return `${trackIds.get(track)}:${section}`;
}

/** Half a belt's width: a branch is drawn from where it clears the belt it leaves to where it reaches the one it joins. */
const HALF_BELT = 15;

/** The stretch of a belt that is drawn: not the ends lying on another belt at a junction (the block covers the join). */
function shownRange(track: Track): [number, number] {
  if (track.closed) return [0, track.total];
  const clear = (s: number, main: Track) => {
    const p = track.at(s);
    const q = main.at(main.project(p));
    return Math.hypot(q.x - p.x, q.y - p.y) >= HALF_BELT;
  };
  let s0 = 0;
  let s1 = track.total;
  for (const j of JUNCTIONS.filter((k) => k.branch === track)) {
    if (j.kind === 'splitter') while (s0 < s1 && !clear(s0, j.main)) s0 += 0.5;
    else while (s1 > s0 && !clear(s1, j.main)) s1 -= 0.5;
  }
  return [s0, s1];
}

/** A straight run of belt between two corners, as laid out (square corners, the way the tiles go). */
interface Run {
  a: Point;
  /** Unit direction, and quarter turns clockwise from east. */
  ux: number;
  uy: number;
  turn: number;
  len: number;
  /** Distance along the laid-out belt where the run starts. */
  from: number;
  /** Stretches of the run on one section each: run-local [start, end] and the section's index. */
  pieces: { start: number; end: number; section: number }[];
}

interface Laid {
  runs: Run[];
  /** Inner corners, with the turn of the run leaving them. */
  corners: { p: Point; turn: number }[];
}

const laidCache = new Map<Track, Laid>();

/**
 * A belt laid out in tiles: its corners as laid (before rounding), trimmed where it lies on another belt at a
 * junction, cut into straight runs, and each run cut where the belt's sections meet.
 */
function laid(track: Track): Laid {
  let out = laidCache.get(track);
  if (out) return out;
  const corners = track.closed ? [...track.bends, track.bends[0]] : [track.pts[0], ...track.bends, track.pts[track.pts.length - 1]];
  const [s0, s1] = shownRange(track);
  let total = 0;
  for (let k = 1; k < corners.length; k++) total += Math.hypot(corners[k].x - corners[k - 1].x, corners[k].y - corners[k - 1].y);
  // Trimmed ends lie on straight legs, where laid-out and rounded distances agree.
  const cutFrom = track.closed ? 0 : s0;
  const cutTo = track.closed ? total : total - (track.total - s1);
  const splitsAt = track.splits.map((s) => track.at(s));
  const runs: Run[] = [];
  let from = 0;
  for (let k = 1; k < corners.length; k++) {
    const p = corners[k - 1];
    const q = corners[k];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    const ux = (q.x - p.x) / len;
    const uy = (q.y - p.y) / len;
    const start = Math.max(0, cutFrom - from);
    const end = Math.min(len, cutTo - from);
    if (end > start) {
      const a = { x: p.x + ux * start, y: p.y + uy * start };
      const turn = Math.abs(ux) > 0.5 ? (ux > 0 ? 0 : 2) : uy > 0 ? 1 : 3;
      // Where the belt's section joints fall on this run.
      const cuts = splitsAt
        .map((c) => (c.x - a.x) * ux + (c.y - a.y) * uy)
        .filter((d, n) => d > 0 && d < end - start && Math.abs((splitsAt[n].x - a.x) * uy - (splitsAt[n].y - a.y) * ux) < 2)
        .sort((m, n) => m - n);
      const edges = [0, ...cuts, end - start];
      const pieces = edges.slice(1).map((e, n) => {
        const mid = { x: a.x + ux * (edges[n] + e) / 2, y: a.y + uy * (edges[n] + e) / 2 };
        return { start: edges[n], end: e, section: track.sectionOf(track.project(mid)) };
      });
      runs.push({ a, ux, uy, turn, len: end - start, from: from + start, pieces });
    }
    from += len;
  }
  const inner = track.closed ? corners.slice(0, -1).map((p, k) => ({ p, turn: runs[k]?.turn ?? 0 })) : corners.slice(1, -1).map((p, k) => ({ p, turn: runs[k + 1]?.turn ?? 0 }));
  out = { runs, corners: inner };
  laidCache.set(track, out);
  return out;
}

/**
 * A belt in Tiny Factory conveyor tiles, chevrons pointing the way it runs. Each section's tiles scroll by how far
 * that section has run; a tile's place depends only on how far along the belt it is, so the loop's sections (which
 * always run together) scroll as one. Corners get a square turn plate; junction blocks are drawn over the joins.
 */
export function drawBelt(ctx: CanvasRenderingContext2D, track: Track, travelled: (section: number) => number): void {
  const { runs, corners } = laid(track);
  const half = T / 2;
  // Shadow under the whole belt first.
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  for (const r of runs) {
    const x0 = Math.min(r.a.x, r.a.x + r.ux * r.len) - half;
    const y0 = Math.min(r.a.y, r.a.y + r.uy * r.len) - half;
    ctx.fillRect(x0, y0 + 4, Math.abs(r.ux) * r.len + T, Math.abs(r.uy) * r.len + T);
  }
  for (const r of runs) {
    for (const piece of r.pieces) {
      // Pieces that end at a corner reach across it, so the corner plate has belt under its edges.
      const start = piece.start - (piece.start === 0 ? half : 0);
      const end = piece.end + (piece.end >= r.len - 0.01 ? half : 0);
      const p0 = { x: r.a.x + r.ux * start, y: r.a.y + r.uy * start };
      const p1 = { x: r.a.x + r.ux * end, y: r.a.y + r.uy * end };
      ctx.save();
      ctx.beginPath();
      ctx.rect(Math.min(p0.x, p1.x) - Math.abs(r.uy) * half, Math.min(p0.y, p1.y) - Math.abs(r.ux) * half, Math.abs(p1.x - p0.x) + Math.abs(r.uy) * T, Math.abs(p1.y - p0.y) + Math.abs(r.ux) * T);
      ctx.clip();
      const shift = (((travelled(piece.section) - r.from) % T) + T) % T;
      for (let d = Math.floor(start / T) * T - T + shift; d < end + T; d += T) {
        tile(ctx, TILES.beltRight.middle, Math.round(r.a.x + r.ux * d - half), Math.round(r.a.y + r.uy * d - half), T, T, r.turn);
      }
      ctx.restore();
    }
  }
  for (const c of corners) tileAt(ctx, TILES.beltPiece, c.p.x, c.p.y, T, c.turn);
}

/** The block where belts meet: a steel housing with an orange band for a splitter, amber and blue for a merger. */
export function junction(ctx: CanvasRenderingContext2D, p: Point, kind: 'splitter' | 'merger'): void {
  const x = Math.round(p.x - 17);
  const y = Math.round(p.y - 17);
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fillRect(x + 2, y + 4, 34, 34);
  pixelPlate(ctx, x, y, 34, 34, PIXEL.steel);
  ctx.fillStyle = PIXEL.steelLight;
  ctx.fillRect(x + 2, y + 2, 30, 4);
  ctx.fillStyle = kind === 'splitter' ? C.orange : C.amber;
  ctx.fillRect(x + 2, y + 6, 30, 6);
  pixelPlate(ctx, x + 8, y + 14, 18, 14, kind === 'splitter' ? PIXEL.dark : '#3b5b8c');
}

/** The operator at their bench: a worker, a long bench with a terminal and a toolbox on it. */
export function drawOperator(ctx: CanvasRenderingContext2D, t: number): void {
  const { x, y } = OPERATOR;
  const bx = Math.round(x + 22);
  const by = Math.round(y - 20);
  for (let k = 0; k < 3; k++) tile(ctx, TILES.bench[k], bx + k * T, by);
  tile(ctx, Math.floor(t / 700) % 2 ? TILES.machine.blue[1] : TILES.machine.blue[0], bx + 4, by - 18);
  tile(ctx, TILES.toolbox, bx + 2 * T - 2, by - 14);
  tileAt(ctx, TILES.worker, x, y - 4);
}

export const TOP_ROW_Y = 148;

export type MachineMode = 'idle' | 'working' | 'jammed';

export function modeOf(crate: CrateView | undefined): MachineMode {
  if (!crate) return 'idle';
  return crate.zone === 'alert' ? 'jammed' : 'working';
}

/** Waiting on your reply in plain text rather than blocked on a prompt. */
export function awaitingReply(crate: CrateView | undefined): boolean {
  return !!crate && crate.zone === 'alert' && AWAITING_REPLY.includes(crate.alertReason ?? '');
}

/** Jam colours: red when blocked on a prompt, yellow when it only awaits your reply (it asked you, or you flagged it). */
export function jamColors(crate: CrateView | undefined): { fill: string; glow: string; cog: string; ink: string } {
  return awaitingReply(crate)
    ? { fill: C.awaiting, glow: 'rgba(250,204,21,0.5)', cog: '#fde047', ink: '#1c1917' }
    : { fill: C.alert, glow: 'rgba(239,68,68,0.5)', cog: '#f87171', ink: '#fff' };
}

const SCREENS: Record<'red' | 'yellow' | 'green' | 'blue', readonly number[]> = TILES.machine;

/** The machine's screen: green and flickering while Claude works, red (blocked) or yellow (awaiting you) when jammed. */
function screenTile(crate: CrateView | undefined, t: number): number {
  const mode = modeOf(crate);
  const frames = mode === 'working' ? SCREENS.green : mode === 'jammed' ? (awaitingReply(crate) ? SCREENS.yellow : SCREENS.red) : SCREENS.blue;
  if (mode === 'idle') return frames[0];
  if (mode === 'jammed') return frames[Math.floor(t / 500) % 2 ? 0 : 2];
  return frames[Math.floor(t / 260) % 3];
}

/** Machine housing behind the crate: a pit the crate sits in, its screen on the left and a smokestack. */
export function machineBack(ctx: CanvasRenderingContext2D, pos: Point, t: number, _index: number, crate: CrateView | undefined): void {
  const mode = modeOf(crate);
  const x = Math.round(pos.x - MACHINE_W / 2);
  const y = Math.round(pos.y - MACHINE_H / 2);
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fillRect(x + 3, y + 6, MACHINE_W, MACHINE_H);
  pixelPlate(ctx, x, y, MACHINE_W, MACHINE_H, PIXEL.steel);
  ctx.fillStyle = mode === 'jammed' ? jamColors(crate).fill : mode === 'working' ? C.orange : '#7d7a8a';
  ctx.fillRect(x + 2, y + 2, MACHINE_W - 4, 4);
  const px = Math.round(pos.x - T);
  const py = Math.round(pos.y - T);
  tile(ctx, TILES.pit[0], px, py);
  tile(ctx, TILES.pit[1], px + T, py);
  tile(ctx, TILES.pit[2], px, py + T);
  tile(ctx, TILES.pit[3], px + T, py + T);
  tile(ctx, screenTile(crate, t), x + 2, Math.round(pos.y - T / 2));
  tile(ctx, TILES.pipeTop, x + MACHINE_W - T - 2, y - 20);
}

/**
 * Jammed gears strain forward, stop, and settle back: a quick nudge, a slower return, then a pause.
 * Returns the rotation in radians for time t.
 */
export function strain(t: number, offset: number): number {
  const phase = ((t + offset) % 1600) / 1600;
  if (phase < 0.12) return 0.32 * Math.sin((phase / 0.12) * (Math.PI / 2));
  if (phase < 0.45) return 0.32 * (1 - (phase - 0.12) / 0.33);
  return 0;
}

/**
 * The cog on the machine's right ticks round while Claude works and jerks against a jam while it's blocked on you.
 * A jammed machine gets a siren and an alert plate. Signs sit on the side away from the bus.
 */
export function machineFront(ctx: CanvasRenderingContext2D, pos: Point, t: number, crate: CrateView | undefined): void {
  const mode = modeOf(crate);
  const jam = jamColors(crate);
  const awaiting = awaitingReply(crate);
  const turn = mode === 'working' ? Math.floor(t / 180) % 4 : mode === 'jammed' && !awaiting && strain(t, pos.x) > 0.1 ? 1 : 0;
  tile(ctx, TILES.cog, Math.round(pos.x + MACHINE_W / 2 - T - 2), Math.round(pos.y - T / 2), T, T, turn);
  if (!crate) return;

  const topRow = pos.y < TOP_ROW_Y + 1;
  if (mode === 'jammed') {
    const by = topRow ? pos.y - MACHINE_H / 2 - 26 : pos.y + MACHINE_H / 2 - 6;
    if (!awaiting && Math.floor(t / 400) % 2 === 0) tileAt(ctx, TILES.siren, pos.x - 26, by + 12);
    pixelPlate(ctx, pos.x - 12, by, 24, 26, jam.fill);
    ctx.fillStyle = jam.ink;
    ctx.font = '900 18px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('!', pos.x, by + 19);
    return;
  }
  const sign = crate.waitingOn ? `⏳ ${crate.waitingOn}` : crate.lastTool;
  if (!sign) return;
  ctx.font = TAG_FONT;
  const label = short(sign, 22);
  const tw = Math.ceil(ctx.measureText(label).width) + 12;
  const sx = Math.round(pos.x - tw / 2);
  const sy = topRow ? pos.y - MACHINE_H / 2 - 18 : pos.y + MACHINE_H / 2 + 4;
  pixelPlate(ctx, sx, sy, tw, 15, PIXEL.dark);
  ctx.fillStyle = crate.waitingOn ? '#93c5fd' : C.amber;
  ctx.textAlign = 'center';
  ctx.fillText(label, sx + tw / 2, sy + 11);
}

/** Dark ground, tiled, with a few rocky tiles scattered over it (the same ones on every load). */
function ground(g: CanvasRenderingContext2D, x: number, w: number, seed: number): void {
  const rnd = seeded(seed);
  const rocky = [32];
  fillTiles(g, TILES.ground, x, 0, w, H);
  for (let r = 0; r * T < H; r++) {
    for (let c = Math.floor(x / T); c * T < x + w; c++) if (rnd() < 0.08) tile(g, rocky[Math.floor(rnd() * rocky.length)], c * T, r * T);
  }
}

export function paintScenery(g: CanvasRenderingContext2D): void {
  ground(g, 0, W, 7);
  for (const [key, a] of Object.entries(AREAS) as [Area, (typeof AREAS)[Area]][]) foundation(g, key, a);
}

/** The warehouse page: ground with rocks and plants, and a walled building with a doorway for the rail. */
export function paintWarehouse(g: CanvasRenderingContext2D): void {
  ground(g, WAREHOUSE_X, W, 23);
  const p = STACKS.platform;
  const WALL = 14;
  const outer = { x: p.x - WALL, y: p.y - WALL, w: p.w + WALL * 2, h: p.h + WALL * 2 };

  // Walls: a band of steel wall tiles round the floor, with a doorway for the rail.
  g.fillStyle = 'rgba(0,0,0,0.45)';
  g.fillRect(outer.x + 6, outer.y + 10, outer.w, outer.h);
  fillTiles(g, TILES.wall[3], outer.x, outer.y, outer.w, outer.h);
  foundation(g, 'warehouse', { ...p, title: 'WAREHOUSE', subtitle: '' });
  const door = { y: TRAIN_Y - 6, h: 52 };
  fillTiles(g, TILES.ground, outer.x - 1, door.y, WALL + 3, door.h);
  pixelPlate(g, outer.x - 4, door.y - 8, WALL + 8, 8, C.orange);
  pixelPlate(g, outer.x - 4, door.y + door.h, WALL + 8, 8, C.orange);
  paintRail(g);
}

/** Rail from the freight station across into the warehouse, drawn over both floors: ballast, sleepers, two rails. */
export function paintRail(g: CanvasRenderingContext2D): void {
  const from = AREAS.freight.x + 10;
  // Ends just past the far engine when the train is at the warehouse.
  const to = TRAIN.warehouseX + 100;
  g.fillStyle = PIXEL.outline;
  g.fillRect(from - 8, TRAIN_Y + 4, to - from + 16, 36);
  g.fillStyle = '#4a3b3f';
  g.fillRect(from - 6, TRAIN_Y + 6, to - from + 12, 32);
  g.fillStyle = '#6b4f3a';
  for (let x = from + 4; x < to; x += 14) g.fillRect(x, TRAIN_Y + 9, 6, 26);
  for (const ry of [TRAIN_Y + 13, TRAIN_Y + 27]) {
    g.fillStyle = PIXEL.outline;
    g.fillRect(from, ry - 1, to - from, 6);
    g.fillStyle = PIXEL.steelLight;
    g.fillRect(from, ry, to - from, 3);
  }
  pixelPlate(g, to - 8, TRAIN_Y + 6, 14, 32, C.orange);
}

export function plant(g: CanvasRenderingContext2D, x: number, y: number, rnd: () => number): void {
  const fronds = 3 + Math.floor(rnd() * 3);
  g.lineCap = 'round';
  for (let k = 0; k < fronds; k++) {
    const ang = -Math.PI / 2 + (rnd() - 0.5) * 1.6;
    const len = 8 + rnd() * 12;
    const ex = x + Math.cos(ang) * len;
    const ey = y + Math.sin(ang) * len;
    g.strokeStyle = C.plant;
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(x + Math.cos(ang + 0.6) * len * 0.6, y + Math.sin(ang + 0.6) * len * 0.6, ex, ey);
    g.stroke();
    g.globalAlpha = 0.7;
    squirclePath(g, ex - 2, ey - 2, 4, 4, 1);
    g.fillStyle = C.plantTip;
    g.fill();
    g.globalAlpha = 1;
  }
}

/** Title plates sit clear of the belts that enter each foundation. */
export const TITLE_INSET: Partial<Record<Area | 'warehouse', number>> = { dock: 52 };

const FLOORS: Record<Area | 'warehouse', number> = { intake: TILES.sandChecker, working: TILES.sand, storage: TILES.sandChecker, dock: TILES.sand, freight: TILES.sandStripes, warehouse: TILES.sand };

/** A room: sand floor tiles, a steel rim, and a wall along the top with the room's name plate on it. */
export function foundation(g: CanvasRenderingContext2D, key: Area | 'warehouse', a: (typeof AREAS)[Area]): void {
  g.fillStyle = 'rgba(0,0,0,0.4)';
  g.fillRect(a.x + 4, a.y + 6, a.w, a.h);
  fillTiles(g, FLOORS[key], a.x, a.y, a.w, a.h);
  // The wall along the top: plain steel panels, every third one banded.
  g.save();
  g.beginPath();
  g.rect(a.x, a.y, a.w, a.h);
  g.clip();
  for (let x = a.x, k = 0; x < a.x + a.w; x += T, k++) tile(g, k % 3 === 1 ? TILES.wall[2] : TILES.wall[3], x, a.y);
  g.restore();
  // Rim: dark outline, light steel, darker steel inside.
  g.strokeStyle = PIXEL.outline;
  g.lineWidth = 2;
  g.strokeRect(a.x - 5, a.y - 5, a.w + 10, a.h + 10);
  g.strokeStyle = PIXEL.steelLight;
  g.lineWidth = 4;
  g.strokeRect(a.x - 2, a.y - 2, a.w + 4, a.h + 4);
  g.strokeStyle = PIXEL.outline;
  g.lineWidth = 2;
  g.strokeRect(a.x + 1, a.y + 1, a.w - 2, a.h - 2);

  g.font = '800 12px ui-monospace, monospace';
  const tw = Math.ceil(g.measureText(a.title).width);
  // Narrow platforms with belt legs at both sides (intake, freight) centre their title between them.
  const centred = a.w < 250 || key === 'freight';
  const left = Math.round(centred ? a.x + (a.w - tw - 20) / 2 : a.x + (TITLE_INSET[key] ?? 16));
  pixelPlate(g, left, a.y + 7, tw + 20, 20, C.orange);
  g.fillStyle = PIXEL.dark;
  g.textAlign = 'left';
  g.fillText(a.title, left + 10, a.y + 21);
}

/** Overhead bridge crane: rails down both sides, a pipe bridge at the trolley's row, and the claw on the trolley. */
export function drawCrane(ctx: CanvasRenderingContext2D, crane: Crane, r: { left: number; right: number; top: number; bottom: number }): void {
  for (const x of [r.left, r.right]) {
    ctx.save();
    ctx.beginPath();
    ctx.rect(x - T / 2, r.top - 6, T, r.bottom - r.top + 12);
    ctx.clip();
    for (let y = r.top - 6; y < r.bottom + 6; y += T) tile(ctx, TILES.rail, Math.round(x - T / 2), Math.round(y));
    ctx.restore();
  }
  const by = Math.round(crane.pos.y);
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.fillRect(r.left - 12, by - 6, r.right - r.left + 24, 18);
  ctx.save();
  ctx.beginPath();
  ctx.rect(r.left - 16, by - T / 2, r.right - r.left + 32, T);
  ctx.clip();
  for (let x = r.left - 16, k = 0; x < r.right + 16; x += T, k++) tile(ctx, TILES.pipeH[1], Math.round(x), by - T / 2);
  ctx.restore();
  tileAt(ctx, TILES.pipeClampH, r.left, by);
  tileAt(ctx, TILES.pipeClampH, r.right, by);
  const tx = crane.pos.x;
  const ty = crane.pos.y;
  // The claw: closed round a crate it holds (or is gripping), with a blue light while it grips.
  if (crane.grip > 0) {
    ctx.fillStyle = `rgba(147,197,253,${0.35 * crane.grip})`;
    ctx.fillRect(Math.round(tx - 22), Math.round(ty - 22), 44, 44);
  }
  tileAt(ctx, TILES.claw, tx, ty, crane.grip > 0.5 ? T - 4 : T);
  ctx.fillStyle = crane.busy ? '#4ade80' : '#57534e';
  ctx.fillRect(Math.round(tx - 3), Math.round(ty - T / 2 - 4), 6, 4);
}
