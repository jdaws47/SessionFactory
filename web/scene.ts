import type { CrateView } from '../src/shared/types';
import { ALL_TRACKS, BELT_SPEED, FREIGHT, fromHopper, fromLoop, leaveDockFrom, onwardFrom, HOPPER_DROP, JUNCTIONS, LOOP, NET, type SlotRef, travel, type Waypoint, YARD } from './belts';
import { AREAS, type Area, CRATE_H, CRATE_W, HOPPER, MACHINE_H, MACHINE_W, type Point, TRAIN_Y, W } from './layout';
import { Crane } from './crane';
import { CELL, cellNear, CELLS, CONFLICTS, REACH_X, REACH_Y, routeCells, SAFE } from './cells';
import { Smoke } from './smoke';
import { STACKS, Stacks, stackSpot, Train, TRAIN, WAREHOUSE_X, WORLD_W } from './warehouse';
import { awaitingReply, C, crateColor, TOP_ROW_Y, drawBelt, drawCrane, drawOperator, fillSquircle, junction, machineBack, machineFront, minutes, outline, paintScenery, paintWarehouse, PIXEL, pixelPlate, RADIUS, sectionKey, short, TAG_FONT } from './paint';
import { T, tile, TILES } from './sprites';

/**
 * A crate's lifecycle. 'floor': on the factory floor. 'toFreight': archived and on its way to the train (belts, freight
 * crane). 'cargo': riding the train. 'yard': parked on a warehouse stack. Unloaded at the factory it is 'floor' again.
 */
export type Phase = 'floor' | 'toFreight' | 'cargo' | 'yard';

/** Off the factory floor for good: on the train or in the warehouse. */
const away = (s: Sprite): boolean => s.phase === 'cargo' || s.phase === 'yard';

interface Leg {
  path: Waypoint[];
  to: SlotRef;
}

export interface Sprite {
  x: number;
  y: number;
  /** Where the crate is heading (or sits); used to keep slots sticky. */
  at: SlotRef;
  /** Where the trip it is on right now ends. */
  currentTo: SlotRef;
  path: Waypoint[];
  /** At most one trip is queued behind the current one, so rapid state changes never pile up detours. */
  next?: Leg;
  /** Where the crate is in its life: see Phase. */
  phase: Phase;
  /** Brought back while on the train or in the warehouse: rides the train home, then heads for `at`. */
  homeward?: boolean;
  /** Fixed place in the wagon while riding the train, so crates don't shuffle when another is unloaded. */
  wagonSlot?: number;
  pileRank: number;
  pileSize: number;
  /** When it came to rest where it is, as a running count (undefined while moving or lifted). */
  settled?: number;
  /** Pile level a crate lowered by crane onto a factory pile lands at (set while the crane carries it). */
  dropLift?: number;
  /** Height in its pile as drawn (levels), easing towards its place so a crate is lifted onto the pile, not teleported. */
  lift?: number;
  /** Seconds spent waiting for the way to clear; the longest-waiting crates claim belt cells first. */
  waited?: number;
}

/** Seconds the train waits after its last crate is loaded (or unloaded) before setting off. */
const TRAIN_DWELL = 1;
/** A crate held up this long (a full lap of the loop takes about 15s) is reported as a likely gridlock. */
const GRIDLOCK_SECONDS = 60;
/** The main loop's sections, every one always running. */
const LOOP_SECTIONS = LOOP.sections().map((_, i) => sectionKey(LOOP, i));


export class Scene {
  private sprites = new Map<string, Sprite>();
  private crates = new Map<string, CrateView>();
  private archivedCount = 0;
  private serverNow = Date.now();
  private clientAtSync = Date.now();
  private staticLayer: HTMLCanvasElement | null = null;
  private staticKey = '';
  /** How far each belt section has travelled (key "belt:section"); sections only advance while carrying something. */
  private beltOffset = new Map<string, number>();
  private running = new Set<string>(LOOP_SECTIONS);
  private lastCrates: CrateView[] = [];
  private cranes = { storage: new Crane(YARD.home), freight: new Crane(FREIGHT.home) };
  readonly train = new Train();
  private gantry = new Crane(STACKS.home, 260, 0.2, 0.35);
  private stacks = new Stacks();
  /** Warehouse gantry jobs in progress: storing a crate from the train, or fetching one for the train. */
  private gantryJobs = new Map<string, 'store' | 'fetch'>();
  /** Camera position along the two-screen world (0 = factory, WAREHOUSE_X = warehouse). */
  camX = 0;
  private camTarget = 0;
  /** Warehouse search: crates that don't match are dimmed. */
  highlight = '';
  private smoke = new Smoke();
  private lastDraw = 0;

  /** A new state snapshot from the server: remember it and lay the floor out for it. */
  setCrates(crates: CrateView[], now: number): void {
    const first = this.crates.size === 0 && this.sprites.size === 0;
    this.serverNow = now;
    this.clientAtSync = Date.now();
    this.crates = new Map(crates.map((c) => [c.id, c]));
    this.lastCrates = crates;
    this.archivedCount = crates.filter((c) => c.archived).length;
    this.relayout(first);
  }

  /** Sends every crate to the spot and pile place the server gave it; archived crates go by train (see below). */
  private relayout(first = false): void {
    const crates = this.lastCrates;
    for (const c of crates) {
      const p = c.placement;
      if (c.archived || !p || p.area === 'warehouse') continue;
      this.place(c, { zone: p.area, slot: p.slot }, first, p.rank, p.pileSize);
    }

    for (const [id, s] of this.sprites) {
      const c = this.crates.get(id);
      if (!c) {
        // Gone from the factory altogether: nothing may keep waiting on it.
        this.sprites.delete(id);
        this.stacks.remove(id);
        this.gantryJobs.delete(id);
        this.train.cargo = this.train.cargo.filter((cid) => cid !== id);
        for (const crane of [...Object.values(this.cranes), this.gantry]) crane.cancel(id);
        this.release(id);
        this.release(`crane:${id}`);
      } else if (c.archived && s.phase === 'floor') {
        this.go(s, { zone: 'freight', slot: 0 });
        s.phase = 'toFreight';
        s.pileRank = 0;
        s.pileSize = 1;
      } else if (c.archived && s.homeward) {
        s.homeward = false;
      }
    }
    // Archived crates the floor has never seen (first load, history import) are already in the warehouse.
    for (const c of crates) {
      if (!c.archived || this.sprites.has(c.id)) continue;
      const spot = this.stacks.place(c.id, this.warehouseSpot(c.id));
      const pos = stackSpot(spot.index, spot.level);
      this.sprites.set(c.id, { ...pos, at: { zone: 'freight', slot: 0 }, currentTo: { zone: 'freight', slot: 0 }, path: [], phase: 'yard', pileRank: 0, pileSize: 1 });
    }
  }

  /** The warehouse spot the server placed an archived crate on. */
  private warehouseSpot(id: string): number | undefined {
    const p = this.crates.get(id)?.placement;
    return p?.area === 'warehouse' ? p.slot : undefined;
  }

  /** Called when the view should follow the train (set by main so the UI updates too). */
  onFollowTrain?: (where: 'factory' | 'warehouse') => void;

  /** The simulation's live state, for tests and debugging. Not for the UI: it reads crates through setCrates(). */
  inspect() {
    return {
      sprites: this.sprites,
      gantryJobs: this.gantryJobs as ReadonlyMap<string, 'store' | 'fetch'>,
      cranes: this.cranes,
      gantry: this.gantry,
      drawOrder: () => this.drawOrder(),
      pileOffset: (s: Sprite) => this.pileOffset(s),
      covered: (s: Sprite) => this.covered(s),
      beltOffset: this.beltOffset as ReadonlyMap<string, number>,
    };
  }
  /** A recalled crate's train has left the warehouse while you watched; follow it once it crosses the page edge. */
  private followHome = false;
  /** Counts crates coming to rest (see Sprite.settled). */
  private arrivals = 0;

  panTo(where: 'factory' | 'warehouse'): void {
    this.camTarget = where === 'factory' ? 0 : WAREHOUSE_X;
  }

  /** Whether a point (world coordinates) is on the train, wherever it is. */
  onTrain(p: Point): boolean {
    const x = this.train.x;
    return p.x > x - TRAIN.half && p.x < x + TRAIN.half && p.y > TRAIN_Y - 36 && p.y < TRAIN_Y + 32;
  }

  get onWarehouse(): boolean {
    return this.camTarget === WAREHOUSE_X;
  }

  /** The crates on the same warehouse stack as this one, top first. */
  stackOf(id: string): string[] {
    const w = this.stacks.where(id);
    return w ? [...this.stacks.stacks[w.index]].reverse() : [id];
  }

  private place(c: CrateView, to: SlotRef, instant: boolean, pileRank: number, pileSize: number): void {
    let s = this.sprites.get(c.id);
    if (!s) {
      const pos = NET[to.zone].slots[to.slot].pos;
      if (instant) {
        s = { ...pos, at: to, currentTo: to, path: [], phase: 'floor', pileRank, pileSize };
      } else if (c.reactivationCount > 0) {
        s = { x: FREIGHT.wagon.x, y: FREIGHT.wagon.y, at: to, currentTo: to, path: travel({ zone: 'freight', slot: 0 }, to), phase: 'floor', pileRank, pileSize };
      } else {
        s = { x: HOPPER_DROP.x, y: HOPPER.y + HOPPER.h - CRATE_H / 2, at: to, currentTo: to, path: fromHopper(to), phase: 'floor', pileRank, pileSize };
      }
      this.sprites.set(c.id, s);
      return;
    }
    if (away(s)) {
      // In the warehouse or on the train: it comes home by train first (see updateWarehouse()).
      s.at = to;
      s.homeward = true;
      s.pileRank = pileRank;
      s.pileSize = pileSize;
      return;
    }
    if (s.phase === 'toFreight') {
      // Still on its way to freight: just turn it round (and give up any place it had in the wagon).
      s.phase = 'floor';
      s.wagonSlot = undefined;
    }
    s.pileRank = pileRank;
    s.pileSize = pileSize;
    if (s.at.zone !== to.zone || s.at.slot !== to.slot) this.go(s, to);
  }

  /** Sends a sprite to a slot along the belts, after finishing the trip it is already on. */
  /**
   * Where a crane should set a crate down: on top of whatever is already there, so it lands where it will stay.
   * Wagon crates get their place in the wagon now; crates for a factory pile are lowered onto its top.
   */
  private dropPoint(id: string, s: Sprite, p: Point, intoWagon: boolean): Point {
    if (intoWagon) {
      if (s.wagonSlot === undefined) s.wagonSlot = this.nextWagonSlot(id);
      return this.train.wagonSpot(s.wagonSlot);
    }
    const spot = NET[s.at.zone].slots[s.at.slot];
    if (s.path.length !== 1 || spot.pos.x !== p.x || spot.pos.y !== p.y) return p;
    const below = [...this.sprites.entries()].filter(([oid, o]) => oid !== id && o.phase === 'floor' && !o.path.length && !o.next && o.at.zone === s.at.zone && o.at.slot === s.at.slot).length;
    const k = Math.min(below, 3);
    s.dropLift = k;
    return { x: p.x - k * 6, y: p.y - k * 6 };
  }

  /** The lowest wagon place not taken by a crate in the wagon or one on its way into it. */
  private nextWagonSlot(id: string): number {
    const taken = new Set([...this.sprites.entries()].filter(([oid, o]) => oid !== id && o.wagonSlot !== undefined).map(([, o]) => o.wagonSlot));
    let n = 0;
    while (taken.has(n)) n++;
    return n;
  }

  /**
   * When a crate's remaining route rides the main loop past the turn-off for `to` before leaving the loop, the
   * route cut short at that turn-off. Undefined when the turn-off isn't ahead on this stretch of loop.
   */
  private turnOffAhead(s: Sprite, to: SlotRef): Waypoint[] | undefined {
    const entry = NET[to.zone].entryLoopS;
    const ahead = (from: number) => (entry - from + LOOP.total) % LOOP.total;
    let prev: { i: number; s: number } | undefined;
    if (s.path[0]?.track === LOOP) prev = { i: -1, s: LOOP.project(s) };
    for (let i = 0; i < s.path.length; i++) {
      const w = s.path[i];
      if (w.track !== LOOP) {
        if (prev) break; // left the loop: the turn-off wasn't on this stretch
        continue;
      }
      const here = LOOP.project(w);
      if (prev && ahead(prev.s) > 0 && ahead(prev.s) <= (here - prev.s + LOOP.total) % LOOP.total) {
        const kept = s.path.slice(0, prev.i + 1);
        const rest = fromLoop(prev.s, to);
        return joins(s, kept, rest) ? [...kept, ...rest] : undefined;
      }
      prev = { i, s: here };
    }
    return undefined;
  }

  private go(s: Sprite, to: SlotRef): void {
    const same = (a: SlotRef, b: SlotRef) => a.zone === b.zone && a.slot === b.slot;
    const id = this.idOf(s);
    // Waiting for a crane to lift it: the job is called off first. If the crane is already at it (or holding it), the
    // lift goes ahead and the crate sets off from where it is put down.
    const waitingFor = s.path[0]?.crane;
    if (this.heldBy(id) || (waitingFor && !this.craneFor(waitingFor).cancel(id))) {
      s.next = same(s.currentTo, to) ? undefined : { path: travel(s.currentTo, to), to };
      s.at = to;
      return;
    }
    if (waitingFor) this.release(`crane:${id}`);
    // Waiting at a yard's pickup to be lifted in, and given another spot in the same yard: lifted to that one instead.
    const yardSpot = NET[to.zone].slots[to.slot];
    if (waitingFor && waitingFor === to.zone && s.currentTo.zone === to.zone && yardSpot.kind === 'crane' && s.path.length === 1) {
      s.path = [{ ...yardSpot.pos, crane: to.zone }];
      s.next = undefined;
      s.currentTo = to;
      s.at = to;
      return;
    }
    const dockBelt = NET.dock.track;
    const here = dockBelt.project(s);
    const onDockBelt = Math.hypot(dockBelt.at(here).x - s.x, dockBelt.at(here).y - s.y) < 2;
    // On the dock's entrance and given another dock spot: it rides up to it. One sent further back goes down a chute
    // (its own spot's, or the next splitter ahead of it) and comes round to the back of the queue: belts only run forward.
    if (to.zone === 'dock' && onDockBelt && s.currentTo.zone === 'dock') {
      const spot = NET.dock.slots[to.slot];
      const at = NET.dock.slots.findIndex((q) => Math.hypot(q.pos.x - s.x, q.pos.y - s.y) < 1);
      if (spot.kind === 'track') {
        s.path =
          at === to.slot
            ? []
            : spot.s >= here
              ? [...dockBelt.between(here, spot.s).map((p) => ({ x: p.x, y: p.y, track: dockBelt })), spot.pos]
              : at >= 0
                ? travel({ zone: 'dock', slot: at }, to)
                : leaveDockFrom(here, to);
        s.next = undefined;
        s.currentTo = to;
        s.at = to;
        return;
      }
    }
    // On the way into a crane yard (storage or freight) but not craned in yet: skip the hop and ride on.
    const craneAt = s.currentTo.zone !== to.zone ? s.path.findIndex((w) => w.crane) : -1;
    const hop = craneAt >= 0 ? s.path[craneAt] : undefined;
    const into = NET[s.currentTo.zone].slots[s.currentTo.slot];
    const onward = hop && into.kind === 'crane' ? onwardFrom(s.currentTo.zone, into.pickupS, to) : [];
    if (hop && into.kind === 'crane' && hop.x === into.pos.x && hop.y === into.pos.y && joins(s, s.path.slice(0, craneAt), onward) && this.craneFor(s.currentTo.zone).cancel(id)) {
      this.release(`crane:${id}`);
      s.path = [...s.path.slice(0, craneAt), ...onward];
      s.dropLift = undefined;
      if (!away(s)) s.wagonSlot = undefined;
      s.next = undefined;
      s.currentTo = to;
      s.at = to;
      return;
    }
    // Sent to another spot in the zone it is on its way to, and not in that zone yet: it turns in for the new spot.
    const zoneBelt = NET[to.zone].track;
    const turnIn = s.currentTo.zone === to.zone && s.currentTo.slot !== to.slot ? s.path.findIndex((w, i) => i > 0 && w.track === zoneBelt && s.path[i - 1].track === LOOP) : -1;
    const fresh = turnIn > 0 ? fromLoop(NET[to.zone].entryLoopS, to) : [];
    if (turnIn > 0 && joins(s, s.path.slice(0, turnIn), fresh)) {
      s.path = [...s.path.slice(0, turnIn), ...fresh];
      s.next = undefined;
      s.currentTo = to;
      s.at = to;
      return;
    }
    // Still riding the loop towards another zone, and the new zone's turn-off is coming up first: take it.
    // (Also when only the spot changed: the trip to the old spot would have to pass the new one's pile.)
    const early = s.currentTo.zone !== to.zone || s.currentTo.slot !== to.slot ? this.turnOffAhead(s, to) : undefined;
    if (early) {
      s.path = early;
      s.next = undefined;
      s.currentTo = to;
      s.at = to;
      return;
    }
    // Heading for the dock from the main loop and not in yet: carry on round the loop instead of entering. (A crate
    // already in the dock never qualifies: it finishes its trip first.)
    const entry = s.currentTo.zone === 'dock' && to.zone !== 'dock' ? s.path.findIndex((w) => w.track === NET.dock.track) : -1;
    const dockEntry = entry > 0 && s.path[entry - 1].track === LOOP ? entry : -1;
    const turnRound = dockEntry > 0 ? fromLoop(NET.dock.entryLoopS, to) : [];
    if (dockEntry > 0 && joins(s, s.path.slice(0, dockEntry), turnRound)) {
      s.path = [...s.path.slice(0, dockEntry), ...turnRound];
      s.next = undefined;
      s.currentTo = to;
      s.at = to;
      return;
    }
    if (!s.path.length && !s.next) {
      s.path = travel(s.currentTo, to);
      s.currentTo = to;
    } else {
      s.next = same(s.currentTo, to) ? undefined : { path: travel(s.currentTo, to), to };
    }
    s.at = to;
  }

  /** Belt cells each crate holds (see cells.ts). A crane holds the cell it will set a crate down on as `crane:<id>`. */
  private claims = new Map<string, Set<number>>();
  /** Why each crate could not move on the last frame (the crates or cranes holding the cells it needs), for debugging. */
  lastBlockers = new Map<string, Set<string>>();

  /** The belt cell under a crate standing on a belt (not held by a crane, not in the wagon or warehouse). */
  private occupiedCell(id: string, s: Sprite): number | undefined {
    if (away(s) || this.heldBy(id)) return undefined;
    if (s.path.length && !s.path[0].crane) {
      const cell = routeCells(s, s.path, undefined, () => true)[0]?.cell;
      // Not on the belt yet (still dropping down the hopper's chute): it stands on no cell.
      if (cell !== undefined) return Math.hypot(CELLS[cell].x - s.x, CELLS[cell].y - s.y) <= CELL ? cell : undefined;
    }
    return cellNear(s);
  }

  /** The cell each crate stands on this frame (see owners()). */
  private standing = new Map<string, number>();

  /** Who holds each cell: crates standing on it, crates and cranes that have claimed it. */
  private owners(): Map<number, Set<string>> {
    const owners = new Map<number, Set<string>>();
    const add = (cell: number, who: string) => owners.set(cell, (owners.get(cell) ?? new Set()).add(who));
    this.standing = new Map();
    for (const [id, s] of this.sprites) {
      const c = this.occupiedCell(id, s);
      if (c === undefined) continue;
      this.standing.set(id, c);
      add(c, id);
    }
    for (const [who, cells] of this.claims) for (const c of cells) add(c, who);
    return owners;
  }

  /**
   * Whether `who` may hold `cell`: nobody else stands on or holds a conflicting cell. Crates resting on the spot a
   * crate is heading for are its pile (it lands on top). A crate already touching another may always move away
   * from where that one stands, even from the bottom of a pile: the belt pulls it out and the crates above drop down.
   */
  private cellFree(cell: number, who: string, owners: Map<number, Set<string>>): boolean {
    // A crane claims for the crate it carries: that crate's pile is its pile too.
    const me = this.sprites.get(who.startsWith('crane:') ? who.slice(6) : who);
    const mine = (o: string) => o === who || o === `crane:${who}` || `crane:${o}` === who;
    for (const c of CONFLICTS[cell]) {
      for (const o of owners.get(c) ?? []) {
        if (mine(o)) continue;
        const other = this.sprites.get(o);
        if (me && other && !this.heldBy(o)) {
          const resting = !other.path.length && !other.next;
          if (resting && other.phase === 'floor' && other.at.zone === me.currentTo.zone && other.at.slot === me.currentTo.slot) continue;
          // Touching as cells see it (the same reach as their conflicts), so no gap between "in the way" and "touching".
          const touching = Math.abs(other.x - me.x) < REACH_X && Math.abs(other.y - me.y) < REACH_Y;
          // ...only moving away from it, never further into it.
          // (A cell stands for anywhere within half a cell of its centre, so its centre may lie a little behind.)
          const away = Math.hypot(CELLS[cell].x - other.x, CELLS[cell].y - other.y) >= Math.hypot(me.x - other.x, me.y - other.y) - CELL / 2;
          if (touching && away && !who.startsWith('crane:') && this.standing.get(o) === c) continue;
        }
        return false;
      }
    }
    return true;
  }

  /**
   * Claims cells for every moving crate and returns how far each may move this frame. A crate takes every cell up
   * to the next safe cell (or the end of its trip) at once, or none; it keeps the cells it already holds ahead of
   * it and gives up the rest. Crates that have waited longest go first.
   */
  private claimCells(budget: number): Map<string, number> {
    // Crates at rest, on a crane, or off the floor hold nothing: only where they stand counts.
    for (const id of [...this.claims.keys()]) {
      const s = this.sprites.get(id);
      if (id.startsWith('crane:')) {
        if (!this.sprites.has(id.slice(6))) this.claims.delete(id);
      } else if (!s || (!s.path.length && !s.next) || away(s) || this.heldBy(id)) this.claims.delete(id);
    }
    const owners = this.owners();
    const allowed = new Map<string, number>();
    this.lastBlockers = new Map();
    const moving = [...this.sprites.entries()].filter(([id, s]) => (s.path.length || s.next) && !away(s) && !this.heldBy(id));
    moving.sort((a, b) => (b[1].waited ?? 0) - (a[1].waited ?? 0) || a[0].localeCompare(b[0]));
    for (const [id, s] of moving) {
      const cells = routeCells(s, s.path, s.next?.path, (c) => c.dist > budget && SAFE[c.cell]);
      const held = this.claims.get(id) ?? new Set<number>();
      if (!cells.length) {
        // Nothing on a belt ahead (a crane hop): it waits for the crane.
        this.release(id, owners);
        continue;
      }
      let t = cells.findIndex((c, k) => k > 0 && c.dist > budget && SAFE[c.cell]);
      if (t < 0) t = cells.length - 1;
      const need = cells.slice(0, t + 1);
      const blockers = new Set<string>();
      // Cells it already holds are checked again too: one it took to land on a pile stops being free for it once
      // the pile starts to leave, or once it is sent on to another spot.
      for (const [i, { cell }] of need.entries()) {
        if ((i === 0 && held.has(cell)) || this.cellFree(cell, id, owners)) continue;
        for (const c of CONFLICTS[cell]) for (const o of owners.get(c) ?? []) if (o !== id) blockers.add(o);
        break;
      }
      let keep: { cell: number; dist: number }[];
      if (!blockers.size) {
        keep = need;
        allowed.set(id, t === cells.length - 1 ? Infinity : need[need.length - 1].dist);
      } else {
        this.lastBlockers.set(id, blockers);
        // Only what it already holds, in order from where it stands (the cell under it counts as held; a crate not
        // on the belt yet holds nothing until it is granted the way on).
        const mine = (cell: number, i: number) => (i === 0 && this.standing.get(id) === cell) || (held.has(cell) && this.cellFree(cell, id, owners));
        const k = need.findIndex(({ cell }, i) => !mine(cell, i));
        keep = k < 0 ? need : need.slice(0, k);
        allowed.set(id, keep.length > 1 ? keep[keep.length - 1].dist : 0);
      }
      this.release(id, owners);
      const mine = new Set(keep.map((c) => c.cell));
      this.claims.set(id, mine);
      for (const c of mine) owners.set(c, (owners.get(c) ?? new Set()).add(id));
    }
    return allowed;
  }

  /** Drops every cell a crate (or crane job) has claimed. */
  private release(who: string, owners?: Map<number, Set<string>>): void {
    for (const c of this.claims.get(who) ?? []) owners?.get(c)?.delete(who);
    this.claims.delete(who);
  }

  /**
   * The dock's entrance only moves crates up, so a crate can find crates that belong behind it resting between it and
   * the spot it is heading for (it reached the dock after them, or came back from the warehouse). Those crates step
   * aside: down their chutes, once round the loop, and back in behind it.
   */
  private stepAside(): void {
    const dockBelt = NET.dock.track;
    for (const [id, s] of this.sprites) {
      if ((s.phase !== 'floor' && s.phase !== 'toFreight') || s.currentTo.zone !== 'dock' || !s.path.length) continue;
      // (It may still be on the loop: the way it needs runs through the queue.)
      if (!s.path.some((w) => w.track === dockBelt)) continue;
      for (const o of this.lastBlockers.get(id) ?? []) {
        const os = this.sprites.get(o);
        if (!os || os.path.length || os.next || os.phase !== 'floor' || os.at.zone !== 'dock' || os.at.slot <= s.currentTo.slot) continue;
        const spot = NET.dock.slots.findIndex((q) => Math.hypot(q.pos.x - os.x, q.pos.y - os.y) < 1);
        if (spot < 0) continue;
        os.path = travel({ zone: 'dock', slot: spot }, os.at, true);
        os.currentTo = os.at;
      }
    }
  }

  update(dt: number): void {
    this.stepAside();
    const allowed = this.claimCells(BELT_SPEED * dt);
    const blocked = new Set([...allowed].filter(([, d]) => d <= 0).map(([id]) => id));
    for (const [id, s] of this.sprites) {
      const was = s.waited ?? 0;
      s.waited = blocked.has(id) ? was + dt : 0;
      // Nothing times out a standoff, so a long one is reported once, with what it waits on.
      if (was < GRIDLOCK_SECONDS && s.waited >= GRIDLOCK_SECONDS) {
        const on = [...(this.lastBlockers.get(id) ?? [])].map((o) => `${this.crates.get(o)?.label ?? o} (${o})`);
        console.warn(`Session Factory: ${this.crates.get(id)?.label ?? id} (${id}) has waited ${GRIDLOCK_SECONDS}s on ${on.join(', ') || 'nothing it can name'}: a gridlock?`);
      }
    }
    // A belt section runs while it carries a crate that is moving; every section of the main loop always runs. Crates only move at
    // belt speed, and only where they hold the way (see claimCells), so the belt is what carries them.
    this.running = new Set(LOOP_SECTIONS);
    for (const [id, s] of this.sprites) {
      if ((!s.path.length && !s.next) || blocked.has(id)) continue;
      const target = s.path[0] ?? s.next?.path[0];
      const belt = target?.track;
      if (belt && !target?.crane) this.running.add(sectionKey(belt, belt.sectionOf(belt.project(s))));
    }
    for (const k of this.running) this.beltOffset.set(k, (this.beltOffset.get(k) ?? 0) + BELT_SPEED * dt);

    for (const [id, s] of this.sprites) {
      const was = { x: s.x, y: s.y };
      let budget = Math.min(BELT_SPEED * dt, allowed.get(id) ?? Infinity);
      while (budget > 0 && (s.path.length || s.next)) {
        if (!s.path.length && s.next) {
          s.path = s.next.path;
          s.currentTo = s.next.to;
          s.next = undefined;
        }
        const p = s.path[0];
        if (p.crane) {
          // Wait (belt stopped) until the crane comes over, picks the crate up and sets it down. Crates for the
          // wagon also wait for the train to be at the freight station.
          const intoWagon = p.crane === 'freight' && p.x === FREIGHT.wagon.x && p.y === FREIGHT.wagon.y;
          if (!intoWagon || this.train.atFactory) this.craneFor(p.crane).request(id, this.dropPoint(id, s, p, intoWagon));
          break;
        }
        const dx = p.x - s.x;
        const dy = p.y - s.y;
        const d = Math.hypot(dx, dy);
        if (d <= budget) {
          s.x = p.x;
          s.y = p.y;
          s.path.shift();
          budget -= d;
        } else {
          s.x += (dx / d) * budget;
          s.y += (dy / d) * budget;
          budget = 0;
        }
      }
      const level = this.pileLevel(s);
      const lift = s.lift ?? level;
      s.lift = Math.abs(level - lift) <= dt * 8 ? level : lift + Math.sign(level - lift) * dt * 8;
      const resting = !s.path.length && !s.next && !this.heldBy(id);
      if (this.heldBy(id) || s.x !== was.x || s.y !== was.y) s.settled = undefined;
      else if (resting && s.settled === undefined) {
        s.settled = ++this.arrivals;
      }
      if (s.phase === 'toFreight' && !s.path.length && !s.next && !this.heldBy(id) && this.train.atFactory) {
        // Lowered into the wagon: it is cargo now (and no longer part of any factory pile).
        s.phase = 'cargo';
        s.pileRank = 0;
        s.pileSize = 1;
        this.train.cargo.push(id);
        this.train.idle = 0;
      }
    }
    const crates = {
      get: (id: string) => this.sprites.get(id),
      move: (id: string, p: Point) => {
        const s = this.sprites.get(id);
        if (s) Object.assign(s, { x: p.x, y: p.y });
      },
      done: (id: string) => {
        this.release(`crane:${id}`);
        const s = this.sprites.get(id);
        // Lifted out of the wagon: its place there is free again.
        if (s && s.phase === 'floor' && s.wagonSlot !== undefined) s.wagonSlot = undefined;
        if (s?.dropLift !== undefined && s.path[0]) {
          // Set down on top of a pile: it rests at the pile's spot, drawn at the height it was lowered to.
          Object.assign(s, { x: s.path[0].x, y: s.path[0].y, lift: s.dropLift, dropLift: undefined });
        }
        if (s?.path[0]?.crane) s.path.shift();
      },
      free: (to: Point, except: string) => {
        // Setting a crate down on a belt: the crane claims that belt cell first, like a crate riding onto it would.
        const cell = cellNear(to);
        if (cell !== undefined) {
          const who = `crane:${except}`;
          if (this.claims.get(who)?.has(cell)) return true;
          const owners = this.owners();
          if (!this.cellFree(cell, who, owners)) return false;
          this.claims.set(who, new Set([cell]));
          return true;
        }
        const me = this.sprites.get(except);
        const mine = me?.currentTo;
        // A crate lowered onto a pile aims at the pile's top; what has to be clear is the pile's own spot.
        const at = me?.dropLift !== undefined && me.path[0] ? me.path[0] : to;
        return ![...this.sprites.entries()].some(([oid, o]) => {
          if (oid === except || this.heldBy(oid) || away(o)) return false;
          // (Belt spots are claimed above.) A crate passing by on a belt is not in the way; only one sitting there is.
          if ((o.path.length || o.next) && !o.path[0]?.crane) return false;
          // Crates already stacked in the same pile spot (or the wagon) don't stop the crane adding another.
          // Set down in the wagon (where it is put, not why: a crate brought back mid-lift still lands there first).
          const intoWagon = Math.abs(to.x - FREIGHT.wagon.x) < TRAIN.wagonW / 2 && Math.abs(to.y - FREIGHT.wagon.y) < CRATE_H;
          // Anything standing in the wagon is part of its pile, including a crate waiting there to be lifted out.
          const inWagon = o.wagonSlot !== undefined || (Math.abs(o.x - FREIGHT.wagon.x) < TRAIN.wagonW / 2 && Math.abs(o.y - FREIGHT.wagon.y) < CRATE_H / 2);
          const pileMate = (mine && !o.path.length && !o.next && o.at.zone === mine.zone && o.at.slot === mine.slot) || (intoWagon && inWagon);
          return !pileMate && Math.abs(o.x - at.x) < CRATE_W - 6 && Math.abs(o.y - at.y) < CRATE_H - 6;
        });
      },
    };
    for (const crane of Object.values(this.cranes)) crane.update(dt, crates);
    this.updateWarehouse(dt);
    const gap = this.camTarget - this.camX;
    this.camX = Math.abs(gap) < 0.5 ? this.camTarget : this.camX + gap * Math.min(1, dt * 5);
  }

  private idOf(sprite: Sprite): string {
    for (const [id, s] of this.sprites) if (s === sprite) return id;
    return '';
  }

  private craneFor(zone: Area): Crane {
    return zone === 'freight' ? this.cranes.freight : this.cranes.storage;
  }

  /** The crane currently holding this crate, if any. */
  private heldBy(id: string): Crane | undefined {
    const { storage, freight } = this.cranes;
    for (const crane of [storage, freight, this.gantry]) if (crane.holding === id) return crane;
    return undefined;
  }

  /**
   * The train and the warehouse gantry. At the freight station the train unloads crates coming home and takes on
   * archived ones; once loading stops it runs to the warehouse, where the gantry stacks its cargo and loads any
   * crates being brought back; then it returns.
   */
  private updateWarehouse(dt: number): void {
    const train = this.train;
    train.update(dt);
    train.cargo = train.cargo.filter((id) => this.sprites.has(id));
    const taken = new Set(train.cargo.map((id) => this.sprites.get(id)!.wagonSlot).filter((n) => n !== undefined));
    for (const id of train.cargo) {
      const s = this.sprites.get(id)!;
      if (s.wagonSlot === undefined) {
        let n = 0;
        while (taken.has(n)) n++;
        s.wagonSlot = n;
        taken.add(n);
      }
      if (!this.heldBy(id)) Object.assign(s, train.wagonSpot(s.wagonSlot));
    }
    for (const [id, s] of this.sprites) {
      if (s.phase !== 'yard' || this.heldBy(id)) continue;
      const spot = this.stacks.spotOf(id);
      if (spot) Object.assign(s, spot);
    }

    const onTheWay = [...this.sprites.values()].some((s) => s.phase === 'toFreight');
    if (train.atFactory) {
      // Unload from the top of the wagon's pile, one crate at a time: the next comes off once the last one has been
      // lifted out (its crane hop is done).
      const lifting = [...this.sprites.values()].some((s) => !away(s) && s.path[0]?.crane === 'freight' && Math.hypot(s.x - FREIGHT.wagon.x, s.y - FREIGHT.wagon.y) < 30);
      const top = [...train.cargo].reverse().find((cid) => this.sprites.get(cid)?.homeward);
      // It comes out over the transfer point, so a crate waiting there to go into the wagon goes in first. Deciding to
      // unload claims the transfer point for the crane straight away, so nothing rides onto it meanwhile.
      const transferBusy = [...this.sprites.values()].some((s) => !away(s) && Math.hypot(s.x - FREIGHT.transfer.x, s.y - FREIGHT.transfer.y) < CRATE_H);
      const claimTransfer = (id: string) => {
        const cell = cellNear(FREIGHT.transfer)!;
        if (!this.cellFree(cell, `crane:${id}`, this.owners())) return false;
        this.claims.set(`crane:${id}`, new Set([cell]));
        return true;
      };
      for (const id of lifting || transferBusy || !top || !claimTransfer(top) ? [] : [top]) {
        // Home: the freight crane lifts it out of the wagon onto the belt, and it heads for its spot.
        const s = this.sprites.get(id)!;
        // It keeps its wagon place until the crane has lifted it out, so nothing is set down on it meanwhile.
        Object.assign(s, { phase: 'floor', homeward: false });
        // The freight crane lifts it from where it sits in the wagon.
        s.path = [{ x: s.x, y: s.y }, ...travel({ zone: 'freight', slot: 0 }, s.at).slice(1)];
        s.next = undefined;
        s.currentTo = s.at;
        train.cargo = train.cargo.filter((cid) => cid !== id);
      }
      const wagonBusy = [...this.sprites.entries()].some(([id, s]) => !away(s) && (this.heldBy(id) === this.cranes.freight || Math.hypot(s.x - FREIGHT.wagon.x, s.y - FREIGHT.wagon.y) < 12));
      const fetchWaiting = [...this.sprites.values()].some((s) => s.phase === 'yard' && s.homeward);
      const work = train.cargo.length > 0 || fetchWaiting;
      const stillUnloading = train.cargo.some((cid) => this.sprites.get(cid)?.homeward);
      if (!onTheWay && !wagonBusy && !stillUnloading && ((work && train.idle > TRAIN_DWELL) || (!work && this.onWarehouse))) train.goTo('warehouse');
    }

    if (train.atWarehouse) {
      // Unload from the top of the wagon's pile: last loaded, first off.
      for (const id of [...train.cargo].reverse()) {
        const s = this.sprites.get(id)!;
        if (s.homeward || this.gantryJobs.has(id)) continue;
        this.stacks.place(id, this.warehouseSpot(id));
        this.gantryJobs.set(id, 'store');
        this.gantry.request(id, this.stacks.spotOf(id)!);
      }
      for (const [id, s] of this.sprites) {
        if (s.phase !== 'yard' || !s.homeward || this.gantryJobs.has(id)) continue;
        this.gantryJobs.set(id, 'fetch');
        if (s.wagonSlot === undefined) s.wagonSlot = this.nextWagonSlot(id);
        this.gantry.request(id, train.wagonSpot(s.wagonSlot));
      }
      if (!this.gantry.busy && !this.gantryJobs.size) {
        // Crates coming home, or archived crates waiting at the freight station, call it back; otherwise an idle
        // train simply follows you to whichever page you're looking at.
        const bringingBack = train.cargo.some((id) => this.sprites.get(id)?.homeward);
        const needed = bringingBack || onTheWay;
        if ((needed && train.idle > TRAIN_DWELL) || (!train.cargo.length && !this.onWarehouse)) {
          train.goTo('factory');
          // Recalls are usually one at a time: follow the crate home (once the train is mostly off this page).
          this.followHome = bringingBack && this.onWarehouse;
        }
      }
    }
    if (this.followHome && (!this.onWarehouse || train.heading >= 0)) this.followHome = false;
    if (this.followHome && train.x < WAREHOUSE_X) {
      this.followHome = false;
      this.onFollowTrain?.('factory');
    }

    this.gantry.update(dt, {
      get: (id) => this.sprites.get(id),
      move: (id, p) => {
        const s = this.sprites.get(id);
        if (s) Object.assign(s, { x: p.x, y: p.y });
      },
      done: (id) => {
        const job = this.gantryJobs.get(id);
        this.gantryJobs.delete(id);
        const s = this.sprites.get(id);
        if (!s) return;
        if (job === 'store') {
          s.phase = 'yard';
          s.wagonSlot = undefined;
          train.cargo = train.cargo.filter((cid) => cid !== id);
          // Brought back while it was being stacked: it waits for the next fetch.
        } else if (job === 'fetch') {
          this.stacks.remove(id);
          s.phase = 'cargo';
          train.cargo.push(id);
        }
        train.idle = 0;
      },
      free: () => true,
    });
  }

  hit(p: Point): string | null {
    for (const [id, s] of this.drawOrder().reverse()) {
      if (s.phase === 'toFreight' || s.phase === 'cargo') continue;
      const { x, y } = this.pileOffset(s);
      if (Math.abs(p.x - x) <= CRATE_W / 2 + 3 && Math.abs(p.y - y) <= CRATE_H / 2 + 3) return id;
    }
    return null;
  }

  private drawOrder(): [string, Sprite][] {
    // Warehouse stacks draw bottom crate first, so higher crates sit on top of lower ones.
    const key = ([id, s]: [string, Sprite]) => {
      const w = s.phase === 'yard' && !this.heldBy(id) ? this.stacks.where(id) : undefined;
      if (w) return stackSpot(w.index, 0).y + w.level * 0.01;
      // Crates in the wagon pile up too: the floor of the wagon, then loading order (last loaded in front).
      if (s.phase === 'cargo' && !this.heldBy(id)) return TRAIN.wagonY + (s.wagonSlot ?? 0) * 0.01;
      // Crates resting in a factory pile share its spot's depth, so the pile's own order (last placed in front) decides.
      const resting = s.phase === 'floor' && !s.path.length && !s.next && !this.heldBy(id);
      return resting ? NET[s.at.zone].slots[s.at.slot].pos.y : s.y;
    };
    // Crates on a crane are in the air: they always draw above the crates they pass over.
    const lifted = ([id]: [string, Sprite]) => (this.heldBy(id) ? 1 : 0);
    return [...this.sprites.entries()].sort((a, b) => lifted(a) - lifted(b) || key(a) - key(b) || b[1].pileRank - a[1].pileRank);
  }

  /** The other crates actually resting in this crate's pile spot (not ones still on their way to it). */
  private restingPileMates(s: Sprite): Sprite[] {
    return [...this.sprites.values()].filter(
      (o) => o !== s && o.phase === 'floor' && o.at.zone === s.at.zone && o.at.slot === s.at.slot && !o.path.length && !o.next,
    );
  }

  /** Buried: another crate already rests on top of it (a crate merely on its way to the pile doesn't count yet). */
  private covered(s: Sprite): boolean {
    return s.pileRank > 0 && this.restingPileMates(s).some((o) => o.pileRank < s.pileRank);
  }

  /** How high in its pile a crate should sit, in levels (0 = on the floor). */
  private pileLevel(s: Sprite): number {
    const moving = s.path.length > 0 || !!s.next;
    // Only crates parked in a factory pile spot stack up; archived crates (train, warehouse) never do.
    // Rank 0 is the crate placed last, on top: the pile rises from the first one placed (shown up to 4 high).
    return moving || away(s) ? 0 : Math.max(0, Math.min(s.pileSize - 1, 3) - s.pileRank);
  }

  private pileOffset(s: Sprite): Point {
    const k = s.lift ?? this.pileLevel(s);
    return { x: s.x - k * 6, y: s.y - k * 6 };
  }

  private now(): number {
    return this.serverNow + (Date.now() - this.clientAtSync);
  }

  draw(ctx: CanvasRenderingContext2D, t: number, opts: { hover: string | null; selected: string | null; terminals: boolean; pixelRatio: number }): void {
    this.drawStatic(ctx, opts.pixelRatio);
    ctx.save();
    ctx.translate(-this.camX, 0);
    for (const track of ALL_TRACKS) drawBelt(ctx, track, (i) => this.beltOffset.get(sectionKey(track, i)) ?? 0);
    for (const j of JUNCTIONS) junction(ctx, j.at, j.kind);
    this.drawHopper(ctx, opts.terminals);
    this.drawTrain(ctx, t);
    drawOperator(ctx, t);

    const machines = this.machineStates();
    machines.forEach((m) => machineBack(ctx, m.pos, t, m.index, m.crate));
    for (const m of machines) {
      const stack = { x: m.pos.x + MACHINE_W / 2 - 18, y: m.pos.y - MACHINE_H / 2 - 16 };
      const mode = m.crate ? (m.crate.zone === 'alert' ? 'jammed' : 'working') : 'idle';
      this.smoke.source(`stack-${m.index}`, stack, mode === 'working', 'stack');
      // Blocked machines belch; one simply awaiting your reply sits quiet.
      this.smoke.source(`belch-${m.index}`, stack, mode === 'jammed' && !awaitingReply(m.crate), 'belch');
    }

    const q = this.highlight.trim().toLowerCase();
    for (const [id, s] of this.drawOrder()) {
      const c = this.crates.get(id);
      if (!c) continue;
      this.drawCrate(ctx, c, s, id === opts.hover, id === opts.selected);
      // Warehouse search: crates that don't match fade back.
      if (q && s.phase === 'yard' && ![c.label, c.jiraKey].some((f) => f?.toLowerCase().includes(q))) {
        fillSquircle(ctx, s.x - CRATE_W / 2 - 1, s.y - CRATE_H / 2 - 1, CRATE_W + 2, CRATE_H + 2, RADIUS.crate, 'rgba(18,16,14,0.78)');
      }
    }

    machines.forEach((m) => machineFront(ctx, m.pos, t, m.crate));
    this.drawJamTag(ctx);
    const dt = this.lastDraw ? Math.min(0.1, (t - this.lastDraw) / 1000) : 0;
    this.lastDraw = t;
    this.smoke.update(dt);
    this.smoke.draw(ctx, (x, y, size) => {
      // Pixel puffs: squares on the 2px grid.
      const q = Math.max(2, Math.round(size / 2) * 2);
      ctx.beginPath();
      ctx.rect(Math.round(x / 2) * 2, Math.round(y / 2) * 2, q, q);
    });
    drawCrane(ctx, this.cranes.storage, YARD.rails);
    drawCrane(ctx, this.cranes.freight, FREIGHT.rails);
    drawCrane(ctx, this.gantry, STACKS.rails);
    this.drawBadges(ctx);
    ctx.restore();
  }

  /**
   * Live tags beside the assembly hall title while machines wait on you: red for sessions blocked on a prompt
   * (permission, the question tool), yellow for ones whose last message asked you something in plain text.
   */
  private drawJamTag(ctx: CanvasRenderingContext2D): void {
    const waiting = [...this.crates.values()].filter((c) => !c.archived && c.zone === 'alert');
    const asked = waiting.filter((c) => awaitingReply(c)).length;
    const blocked = waiting.length - asked;
    const tags = [
      ...(blocked ? [{ label: `${blocked} jammed · blocked on you`, fill: C.alert, ink: '#fff' }] : []),
      ...(asked ? [{ label: `${asked} awaiting your reply`, fill: C.awaiting, ink: '#1c1917' }] : []),
    ];
    if (!tags.length) return;
    const a = AREAS.working;
    ctx.font = '800 12px ui-monospace, monospace';
    let left = a.x + 16 + ctx.measureText(a.title).width + 34;
    ctx.font = TAG_FONT;
    ctx.textAlign = 'left';
    for (const tag of tags) {
      const w = Math.ceil(ctx.measureText(tag.label).width) + 16;
      pixelPlate(ctx, left, a.y + 7, w, 20, tag.fill);
      ctx.fillStyle = tag.ink;
      ctx.fillText(tag.label, left + 8, a.y + 21);
      left += w + 8;
    }
  }

  private machineStates(): { pos: Point; index: number; crate?: CrateView }[] {
    return NET.working.slots.map((slot, index) => {
      const entry = [...this.sprites.entries()].find(([, s]) => s.phase === 'floor' && s.at.zone === 'working' && s.at.slot === index && s.pileRank === 0 && !s.path.length && !s.next);
      return { pos: slot.pos, index, crate: entry ? this.crates.get(entry[0]) : undefined };
    });
  }

  /** Scenery that never changes is painted once into an offscreen canvas per size. */
  private drawStatic(ctx: CanvasRenderingContext2D, ratio: number): void {
    const key = `${ctx.canvas.width}x${ctx.canvas.height}`;
    if (!this.staticLayer || this.staticKey !== key) {
      const layer = document.createElement('canvas');
      layer.width = Math.round(ctx.canvas.width * (WORLD_W / W));
      layer.height = ctx.canvas.height;
      const g = layer.getContext('2d')!;
      g.setTransform(ratio, 0, 0, ratio, 0, 0);
      paintScenery(g);
      paintWarehouse(g);
      this.staticLayer = layer;
      this.staticKey = key;
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(this.staticLayer, -Math.round(this.camX * ratio), 0);
    ctx.restore();
  }

  /** The hopper: a pit with a steel lip that new crates drop out of onto the intake belt. */
  private drawHopper(ctx: CanvasRenderingContext2D, clickable: boolean): void {
    const { x, y, w, h } = HOPPER;
    const cx = Math.round(x + w / 2);
    const top = Math.round(y + h - 2 * T);
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(cx - T + 3, top + 6, 2 * T, 2 * T);
    tile(ctx, TILES.pit[0], cx - T, top);
    tile(ctx, TILES.pit[1], cx, top);
    tile(ctx, TILES.pit[2], cx - T, top + T);
    tile(ctx, TILES.pit[3], cx, top + T);
    pixelPlate(ctx, cx - T - 6, top - 6, 2 * T + 12, 10, C.orange);
    ctx.font = TAG_FONT;
    ctx.textAlign = 'center';
    const label = clickable ? 'NEW SESSION' : 'HOPPER';
    const lw = Math.ceil(ctx.measureText(label).width) + 12;
    pixelPlate(ctx, cx - lw / 2, y - 2, lw, 16, PIXEL.dark);
    ctx.fillStyle = C.amber;
    ctx.fillText(label, cx, y + 10);
  }

  /** The freight train: one wagon with an engine at each end, since it shuttles both ways. */
  private drawTrain(ctx: CanvasRenderingContext2D, _t: number): void {
    const a = AREAS.freight;
    const cx = this.train.x;
    const wagonX = Math.round(cx - TRAIN.wagonW / 2);
    const engines = [cx - TRAIN.half, cx + TRAIN.half - 40];
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(Math.round(cx - TRAIN.half) + 3, TRAIN_Y - 10, TRAIN.half * 2, 30);
    // The wagon: a flatbed with hazard-striped sides.
    pixelPlate(ctx, wagonX, TRAIN_Y - 14, TRAIN.wagonW, 30, '#4a3b3f');
    ctx.save();
    ctx.beginPath();
    ctx.rect(wagonX, TRAIN_Y + 4, TRAIN.wagonW, 14);
    ctx.clip();
    for (let x = wagonX, k = 0; x < wagonX + TRAIN.wagonW; x += T, k++) tile(ctx, TILES.barrier[k === 0 ? 0 : 1], x, TRAIN_Y - 4, T, T);
    ctx.restore();
    // An engine at each end, facing out.
    engines.forEach((ex, k) => {
      ctx.save();
      if (k === 0) {
        ctx.translate(Math.round(ex) + 40, 0);
        ctx.scale(-1, 1);
        tile(ctx, TILES.cart, 0, TRAIN_Y - 26, 40, 40);
      } else {
        tile(ctx, TILES.cart, Math.round(ex), TRAIN_Y - 26, 40, 40);
      }
      ctx.restore();
    });
    // Only the engine in front, the one doing the pulling, smokes.
    this.smoke.source('engine-east', { x: engines[1] + 10, y: TRAIN_Y - 31 }, this.train.heading > 0, 'engine');
    this.smoke.source('engine-west', { x: engines[0] + 30, y: TRAIN_Y - 31 }, this.train.heading < 0, 'engine');
    ctx.font = TAG_FONT;
    ctx.textAlign = 'center';
    const label = `${this.archivedCount} archived · click to browse`;
    const lw = Math.ceil(ctx.measureText(label).width) + 12;
    pixelPlate(ctx, a.x + a.w / 2 - lw / 2, a.y + a.h - 24, lw, 16, PIXEL.dark);
    ctx.fillStyle = C.text;
    ctx.fillText(label, a.x + a.w / 2, a.y + a.h - 12);
  }

  private drawCrate(ctx: CanvasRenderingContext2D, c: CrateView, s: Sprite, hover: boolean, selected: boolean): void {
    const moving = s.path.length > 0 || !!s.next;
    const off = this.pileOffset(s);
    const x = Math.round(off.x - CRATE_W / 2);
    const y = Math.round(off.y - CRATE_H / 2);
    // Ended sessions look dimmed wherever their crate is: parked, on a belt, on a crane or on the train.
    const parked = c.zone === 'storage';
    const buried = !moving && !away(s) && this.covered(s);
    const holder = this.heldBy(c.id);
    const lifted = holder ? holder.lift : 0;

    ctx.save();
    ctx.globalAlpha = parked ? 0.62 : 1;
    // Top-down: a lifted crate is closer to the camera, so its shadow falls further away.
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.fillRect(x + 2 + 4 * lifted, y + 4 + 10 * lifted, CRATE_W, CRATE_H);
    const size = Math.round(CRATE_W * (1 + 0.12 * lifted));
    const bx = Math.round(x + (CRATE_W - size) / 2);
    const by = Math.round(y + (CRATE_H - size) / 2);
    tile(ctx, TILES.box, bx, by, size, size);
    // The session's colour as a sticker on the box, so a crate is known by more than its tag.
    pixelPlate(ctx, bx + size - 12, by + 6, 8, 8, crateColor(c.id, 55));
    ctx.restore();
    if (buried) return;

    if (holder) outline(ctx, bx - 2, by - 2, size + 4, size + 4, 'rgba(147,197,253,0.9)');
    if (selected || hover) outline(ctx, x - 4, y - 4, CRATE_W + 8, CRATE_H + 8, selected ? C.amber : '#fff');
    // Moving crates keep their tag short; parked and hovered ones show the whole label. In an assembler the tag
    // hangs off the machine on the side facing the bus (the tool sign takes the other side).
    const inMachine = !moving && s.phase === 'floor' && s.at.zone === 'working';
    const slot = NET.working.slots[s.at.slot]?.pos;
    if (inMachine && slot) {
      const topRow = slot.y < TOP_ROW_Y + 1;
      this.drawTag(ctx, c, { cx: slot.x, top: topRow ? slot.y + MACHINE_H / 2 + 3 : undefined, bottom: topRow ? undefined : slot.y - MACHINE_H / 2 - 3 }, parked, !hover);
    } else {
      this.drawTag(ctx, c, { left: x + CRATE_W, cy: y + CRATE_H / 2 }, parked, moving && !hover);
    }
  }

  /**
   * The label tag: a pixel card with the label, and the ticket under it when it differs. Tied to the crate's side
   * (`left`, `cy`), or centred on `cx` with its top or bottom edge at `top` / `bottom`.
   */
  private drawTag(ctx: CanvasRenderingContext2D, c: CrateView, at: { left?: number; cy?: number; cx?: number; top?: number; bottom?: number }, dim: boolean, brief: boolean): void {
    ctx.save();
    ctx.globalAlpha = dim ? 0.7 : 1;
    ctx.font = TAG_FONT;
    const label = short(c.label, brief ? 14 : 22);
    const key = !brief && c.jiraKey && c.jiraKey !== c.label ? c.jiraKey : undefined;
    const w = Math.ceil(Math.max(ctx.measureText(label).width, key ? ctx.measureText(key).width : 0)) + 10;
    const h = key ? 26 : 15;
    let tx: number;
    let ty: number;
    if (at.left !== undefined && at.cy !== undefined) {
      tx = at.left + 6;
      ty = Math.round(at.cy - h / 2);
      ctx.fillStyle = PIXEL.outline;
      ctx.fillRect(at.left, at.cy - 1, 6, 2);
    } else {
      tx = Math.round((at.cx ?? 0) - w / 2);
      ty = at.top !== undefined ? at.top : (at.bottom ?? 0) - h;
    }
    pixelPlate(ctx, tx, ty, w, h, PIXEL.card);
    ctx.fillStyle = crateColor(c.id, 45);
    ctx.fillRect(tx + 2, ty + 2, 2, h - 4);
    ctx.fillStyle = PIXEL.ink;
    ctx.textAlign = 'left';
    ctx.fillText(label, tx + 6, ty + 11);
    if (key) {
      ctx.fillStyle = PIXEL.inkDim;
      ctx.fillText(key, tx + 6, ty + 22);
    }
    ctx.restore();
  }

  /** Crate badges (SHIP? everywhere; pile count and wait time when parked), drawn last so nothing covers them. */
  private drawBadges(ctx: CanvasRenderingContext2D): void {
    for (const [id, s] of this.drawOrder()) {
      const c = this.crates.get(id);
      const parked = !s.path.length && !s.next && !this.heldBy(id);
      if (!c || s.phase !== 'floor' || (parked && this.covered(s))) continue;
      const top = this.pileOffset(s);
      const x = Math.round(top.x - CRATE_W / 2);
      const y = Math.round(top.y - CRATE_H / 2);
      ctx.font = TAG_FONT;
      ctx.textAlign = 'center';
      const under = parked ? this.restingPileMates(s).filter((o) => o.pileRank > s.pileRank).length : 0;
      if (under > 0) {
        const label = `+${under}`;
        const w = Math.ceil(ctx.measureText(label).width) + 8;
        pixelPlate(ctx, x - 10, y - 10, w, 14, PIXEL.card);
        ctx.fillStyle = PIXEL.ink;
        ctx.fillText(label, x - 10 + w / 2, y + 1);
      }
      if (parked && c.zone === 'dock') {
        const label = minutes(this.now() - c.zoneSince);
        const w = Math.ceil(ctx.measureText(label).width) + 8;
        pixelPlate(ctx, x + CRATE_W / 2 - w / 2, y - 18, w, 14, PIXEL.dark);
        ctx.fillStyle = C.amber;
        ctx.fillText(label, x + CRATE_W / 2, y - 7);
      }
      // "Ready to ship" belongs to the session, so it travels with the crate.
      if (c.readyToShip) {
        pixelPlate(ctx, x - 6, y + CRATE_H - 6, 34, 14, C.ship);
        ctx.fillStyle = '#052e22';
        ctx.fillText('SHIP?', x + 11, y + CRATE_H + 5);
      }
    }
  }
}

/**
 * A rerouted path must carry on from exactly where the kept part ends (or from the crate itself): crates never
 * jump. Rerouting that would break that is refused and the crate finishes its current trip instead.
 */
function joins(s: Point, kept: Point[], next: Point[]): boolean {
  const from = kept.length ? kept[kept.length - 1] : s;
  return next.length > 0 && Math.hypot(next[0].x - from.x, next[0].y - from.y) < 3;
}