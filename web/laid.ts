import { JUNCTIONS, type Track } from './belts';
import type { Point } from './layout';

/** Half a belt's width: a branch is shown from where it clears the belt it leaves to where it reaches the one it joins. */
export const HALF_BELT = 15;

/** The stretch of a belt that is shown: not the ends lying on another belt at a junction (the block covers the join). */
export function shownRange(track: Track): [number, number] {
  if (track.closed) return [0, track.total];
  const clear = (s: number, main: Track) => {
    const p = track.at(s);
    const q = main.at(main.project(p));
    return Math.hypot(q.x - p.x, q.y - p.y) >= HALF_BELT;
  };
  let s0 = 0;
  let s1 = track.total;
  for (const j of JUNCTIONS) {
    for (const b of j.branches.filter((k) => k.track === track)) {
      if (b.kind === 'splitter') while (s0 < s1 && !clear(s0, j.main)) s0 += 0.5;
      else while (s1 > s0 && !clear(s1, j.main)) s1 -= 0.5;
    }
  }
  return [s0, s1];
}

/** A straight run of belt between two corners, as laid out (square corners). */
export interface Run {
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

export interface Laid {
  runs: Run[];
  /** Inner corners: the turn of the run arriving and of the run leaving. */
  corners: { p: Point; from: number; to: number }[];
}

const cache = new Map<Track, Laid>();

/**
 * A belt laid out square: its corners as laid (before rounding), trimmed where it lies on another belt at a
 * junction, cut into straight runs, and each run cut where the belt's sections meet.
 */
export function laid(track: Track): Laid {
  let out = cache.get(track);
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
  const turns: number[] = [];
  let from = 0;
  for (let k = 1; k < corners.length; k++) {
    const p = corners[k - 1];
    const q = corners[k];
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    const ux = (q.x - p.x) / len;
    const uy = (q.y - p.y) / len;
    const turn = Math.abs(ux) > 0.5 ? (ux > 0 ? 0 : 2) : uy > 0 ? 1 : 3;
    turns.push(turn);
    const start = Math.max(0, cutFrom - from);
    const end = Math.min(len, cutTo - from);
    if (end > start) {
      const a = { x: p.x + ux * start, y: p.y + uy * start };
      // Where the belt's section joints fall on this run.
      const cuts = splitsAt
        .map((c) => (c.x - a.x) * ux + (c.y - a.y) * uy)
        .filter((d, n) => d > 0 && d < end - start && Math.abs((splitsAt[n].x - a.x) * uy - (splitsAt[n].y - a.y) * ux) < 2)
        .sort((m, n) => m - n);
      const edges = [0, ...cuts, end - start];
      const pieces = edges.slice(1).map((e, n) => {
        const mid = { x: a.x + (ux * (edges[n] + e)) / 2, y: a.y + (uy * (edges[n] + e)) / 2 };
        return { start: edges[n], end: e, section: track.sectionOf(track.project(mid)) };
      });
      runs.push({ a, ux, uy, turn, len: end - start, from: from + start, pieces });
    }
    from += len;
  }
  const inner = track.closed
    ? corners.slice(0, -1).map((p, k) => ({ p, from: turns[(k - 1 + turns.length) % turns.length], to: turns[k] }))
    : corners.slice(1, -1).map((p, k) => ({ p, from: turns[k], to: turns[k + 1] }));
  out = { runs, corners: inner };
  cache.set(track, out);
  return out;
}
