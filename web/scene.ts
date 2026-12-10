import type { CrateView } from '../src/shared/types';
import { BELT_SPEED, FREIGHT, fromHopper, fromLoop, leaveDockFrom, onwardFrom, HOPPER_DROP, LOOP, NET, slotAt, type SlotRef, type Track, travel, type Waypoint, YARD } from './belts';
import { type Area, CRATE_H, CRATE_W, HOPPER, type Point } from './layout';
import { Crane } from './crane';
import { CELL, cellNear, CELLS, CONFLICTS, REACH_X, REACH_Y, routeCells, SAFE } from './cells';
import { Piles } from './piles';
import { SPOTS, STACKS, WAREHOUSE_X } from './warehouse';
import { Tube, TUBE, type TubeEnd } from './tube';
import { awaitingReply, type MachineMode, modeOf, sectionKey } from './paint';

/** One crate as the 3D view draws it (see Scene.view). */
/** What the warehouse gantry is doing with a crate besides moving it between piles: shelving it, or sending it home. */
type GantryJob = 'store' | 'fetch';

type YardName = 'storage' | 'warehouse';

/**
 * A crane yard: crates piled on spots, served by one crane. Storage and the warehouse are both yards and stack the same
 * way (see Piles): a crane only ever lifts a crate off the top of its pile.
 */
interface Yard {
  name: YardName;
  crane: Crane;
  piles: Piles;
  /** The pile a crate in this yard belongs on, while it stays in the yard (undefined once it is on its way out). */
  home(id: string): number | undefined;
}

export interface ViewCrate {
  id: string;
  crate: CrateView;
  /** Floor spot under the crate (a pile's or stack's own spot, not shifted per level). */
  x: number;
  y: number;
  /** Pile level it sits at (0 = bottom), and how far a crane has lifted it (0..1). */
  level: number;
  lift: number;
  /**
   * What it rests on: a belt or the floor (storage yard, warehouse); 'mouth' on a crane over one of the tube's mouths
   * (it hangs there in the air); 'tube' on a trip through the tube (see `tube`).
   */
  stands: 'belt' | 'floor' | 'mouth' | 'tube';
  /** On a trip through the tube: how far along it is (0 over the sending mouth, 1 over the far one) and where to. */
  tube?: { u: number; to: TubeEnd };
  phase: Phase;
  moving: boolean;
  held: boolean;
  /** Buried under another crate in its pile. */
  covered: boolean;
  /** Crates under it in its pile. */
  under: number;
  /** Left out of a warehouse search. */
  faded: boolean;
  /** Found by a warehouse search. */
  found: boolean;
  /** A new crate still falling into the hopper: the share of its fall left (1 just dropped, 0 landed and out). */
  falling: number;
  /** Riding a belt: the way the belt runs under it (radians, floor px: atan2 of its direction). */
  heading?: number;
}

export interface SceneView {
  /** In draw order (lifted crates last). */
  crates: ViewCrate[];
  cranes: Record<'storage' | 'freight' | 'gantry', Crane>;
  tube: Tube;
  machines: { pos: Point; crate?: CrateView; mode: MachineMode; asked: boolean }[];
  /** How far a belt section has run, px. */
  travelled: (track: Track, section: number) => number;
  camX: number;
  archivedCount: number;
  now: number;
}

/**
 * A crate's lifecycle. 'floor': on the factory floor. 'toFreight': archived and on its way to the tube (belts, freight
 * crane). 'tube': in the tube (from being dropped into a mouth until it is caught at the other end). 'yard': parked on
 * a warehouse stack. Caught at the factory it is 'floor' again.
 */
export type Phase = 'floor' | 'toFreight' | 'tube' | 'yard';

/** Off the factory floor for good: in the tube or in the warehouse. */
const away = (s: Sprite): boolean => s.phase === 'tube' || s.phase === 'yard';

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
  /** Brought back while in the tube or the warehouse: comes home through the tube, then heads for `at`. */
  homeward?: boolean;
  pileRank: number;
  pileSize: number;
  /** When it came to rest where it is, as a running count (undefined while moving or lifted). */
  settled?: number;
  /** The yard pile a crane is carrying the crate to, while it carries it there. */
  dropOn?: { yard: YardName; index: number };
  /** Height in its pile as drawn (levels), easing towards its place so a crate is lifted onto the pile, not teleported. */
  lift?: number;
  /** Seconds spent waiting for the way to clear; the longest-waiting crates claim belt cells first. */
  waited?: number;
  /** A new crate falling into the hopper: seconds until it comes out onto the belt below (it holds still till then). */
  falling?: number;
  /** A new crate with no place on the intake belt yet: it stays in the hopper until it has one. */
  inHopper?: boolean;
}

/** Seconds a new crate takes to fall into the hopper and come out onto the intake belt under it. */
export const HOPPER_FALL = 2.9;
/** A crate held up this long (a full lap of the loop takes about 20s) is reported as a likely gridlock. */
const GRIDLOCK_SECONDS = 60;

/** Whether a warehouse search (lower-cased) matches a crate's label or Jira key. */
function matches(c: CrateView, q: string): boolean {
  return [c.label, c.jiraKey].some((f) => f?.toLowerCase().includes(q));
}

/** The main loop's sections, every one always running. */
const LOOP_SECTIONS = LOOP.sections().map((_, i) => sectionKey(LOOP, i));


export class Scene {
  private sprites = new Map<string, Sprite>();
  private crates = new Map<string, CrateView>();
  private archivedCount = 0;
  private serverNow = Date.now();
  private clientAtSync = Date.now();
  /** How far each belt section has travelled (key "belt:section"); sections only advance while carrying something. */
  private beltOffset = new Map<string, number>();
  private running = new Set<string>(LOOP_SECTIONS);
  private lastCrates: CrateView[] = [];
  private cranes = { storage: new Crane(YARD.home, { pivot: YARD.post }), freight: new Crane(FREIGHT.home, { pivot: FREIGHT.post }) };
  readonly tube = new Tube();
  private gantry = new Crane(STACKS.home, { speed: 170, accel: 110, pause: 0.4, clawSeconds: 0.6 });
  /** Storage and the warehouse: see Yard. */
  private yards: Record<YardName, Yard> = {
    storage: { name: 'storage', crane: this.cranes.storage, piles: new Piles(NET.storage.slots.map((slot) => slot.pos)), home: (id) => this.storageHome(id) },
    warehouse: { name: 'warehouse', crane: this.gantry, piles: new Piles(SPOTS), home: (id) => this.warehouseHome(id) },
  };
  /** Warehouse gantry jobs in progress: storing a crate caught from the tube, or fetching one to drop into it. */
  private gantryJobs = new Map<string, GantryJob>();
  /**
   * Digging a crate out from under others: its yard and pile, the pile the crates on it go to and those crates (top one
   * first). Once it has gone (or stays after all: `done`) they go back, and nothing else is set down on its pile until
   * they are back. A yard digs out one crate at a time.
   */
  private digs = new Map<string, { yard: Yard; from: number; to: number; aside: string[]; done?: boolean }>();
  /** Crates a yard's crane is moving from one of its piles to another, and the pile each goes to. */
  private restack = new Map<string, { yard: Yard; to: number }>();
  /** Camera position along the two-screen world (0 = factory, WAREHOUSE_X = warehouse). */
  camX = 0;
  private camTarget = 0;
  /** Warehouse search: crates that don't match are dimmed. */
  highlight = '';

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

  /** Sends every crate to the spot and pile place the server gave it; archived crates go by tube (see below). */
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
        this.forget(id);
        this.gantryJobs.delete(id);
        if (this.tube.trip?.id === id) this.tube.clear();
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
        // Not fetched yet: it stays on its stack. (Once the gantry has it, it goes home and comes straight back.)
        if (s.phase === 'yard' && this.gantryJobs.get(id) === 'fetch' && this.gantry.cancel(id)) {
          this.abortTrip(id);
          this.gantryJobs.delete(id);
          this.endDig(id);
        }
      }
    }
    // Archived crates the floor has never seen (first load, history import) are already in the warehouse, and crates
    // placed straight onto storage spots are already piled there: bottom first, in the server's pile order.
    const bottomFirst = (a: CrateView, b: CrateView) => (b.placement?.rank ?? 0) - (a.placement?.rank ?? 0);
    const { storage, warehouse } = this.yards;
    for (const c of crates.filter((c) => c.archived && !this.sprites.has(c.id)).sort(bottomFirst)) {
      const index = warehouse.piles.push(c.id, this.warehouseSpot(c.id) ?? warehouse.piles.lowest());
      const pos = warehouse.piles.centres[index];
      this.sprites.set(c.id, { ...pos, at: { zone: 'freight', slot: 0 }, currentTo: { zone: 'freight', slot: 0 }, path: [], phase: 'yard', pileRank: 0, pileSize: 1 });
    }
    for (const c of crates.filter((c) => this.storageHome(c.id) !== undefined && !storage.piles.where(c.id) && !this.heldBy(c.id)).sort(bottomFirst)) {
      const s = this.sprites.get(c.id)!;
      if (storage.piles.indexAt(s) === s.at.slot) storage.piles.push(c.id, s.at.slot);
    }
    this.reconcile();
  }

  /** Storage: the spot the server placed a crate on, once it is parked in the yard (no trip left). */
  private storageHome(id: string): number | undefined {
    const s = this.sprites.get(id);
    return s && s.phase === 'floor' && s.at.zone === 'storage' && !s.path.length && !s.next ? s.at.slot : undefined;
  }

  /** Warehouse: the spot the server placed a shelved crate on (or the pile it is on, without one). */
  private warehouseHome(id: string): number | undefined {
    const s = this.sprites.get(id);
    if (!s || s.phase !== 'yard' || s.homeward) return undefined;
    const spot = this.warehouseSpot(id);
    return spot === undefined ? this.yards.warehouse.piles.where(id)?.index : Math.min(spot, SPOTS.length - 1);
  }

  /** The yard whose piles a crate is in, if any. */
  private yardOf(id: string): Yard | undefined {
    return Object.values(this.yards).find((y) => y.piles.where(id));
  }

  /** The yard pile a crate rests on: the yard, the pile and its level in it. */
  private pileOf(id: string): { yard: Yard; index: number; level: number } | undefined {
    for (const yard of Object.values(this.yards)) {
      const w = yard.piles.where(id);
      if (w) return { yard, ...w };
    }
    return undefined;
  }

  /**
   * Whether a crane may lift a crate now: only off the top of its pile (or when it is in no pile). A buried one is dug
   * out first: the yard's crane moves the crates on it, the top one first, onto the nearest of the lowest other piles,
   * and they go back once it has gone (see reconcile). Crates on it that are leaving the yard anyway aren't set aside:
   * it waits for them to go. Crates set down on it while it is dug out go aside too. One dig at a time per yard, and none
   * starts while the crane carries a crate onto that pile (it would land unaccounted for).
   */
  private liftable(yard: Yard, id: string): boolean {
    const w = yard.piles.where(id);
    if (!w || w.level === yard.piles.stacks[w.index].length - 1) return true;
    const above = yard.piles.stacks[w.index].slice(w.level + 1).reverse().filter((o) => yard.home(o) !== undefined);
    const dig = this.digs.get(id);
    if (dig && !dig.done) {
      for (const other of above.filter((o) => !this.moving(o))) {
        this.moveTo(yard, other, dig.to);
        if (!dig.aside.includes(other)) dig.aside.push(other);
      }
      return false;
    }
    if ([...this.digs.values()].some((d) => d.yard === yard)) return false;
    const carried = yard.crane.holding ? this.sprites.get(yard.crane.holding)?.dropOn : undefined;
    if (carried?.yard === yard.name && carried.index === w.index) return false;
    const keepClear = new Set([w.index, yard.home(id)]);
    // Never aside onto a crate waiting to leave (see pileFree).
    const leaving = (i: number) => yard.piles.stacks[i].some((o) => yard.home(o) === undefined);
    const others = yard.piles.stacks.map((st, i) => ({ i, h: st.length })).filter((o) => !keepClear.has(o.i) && !leaving(o.i));
    if (!others.length) return false;
    const lowest = Math.min(...others.map((o) => o.h));
    const here = yard.piles.centres[w.index];
    const dist = (i: number) => Math.hypot(yard.piles.centres[i].x - here.x, yard.piles.centres[i].y - here.y);
    const to = others.filter((o) => o.h === lowest).sort((a, b) => dist(a.i) - dist(b.i))[0].i;
    for (const other of above) this.moveTo(yard, other, to);
    this.digs.set(id, { yard, from: w.index, to, aside: above });
    return false;
  }

  /** Whether a crate's move to another pile is under way: queued with its yard's crane, or in its claw. */
  private moving(id: string): boolean {
    const move = this.restack.get(id);
    return !!move && move.yard.crane.has(id);
  }

  /** Queues a yard's crane to move a crate from its pile onto the top of another. */
  private moveTo(yard: Yard, id: string, to: number): void {
    yard.crane.cancel(id);
    this.restack.set(id, { yard, to });
    yard.crane.request(id, yard.piles.centres[to]);
  }

  /**
   * A dug-out crate has gone (or stays after all): moves of the crates set aside that haven't been picked up yet are
   * called off (they never left), and the rest go back on its pile (see reconcile).
   */
  private endDig(id: string): void {
    const d = this.digs.get(id);
    if (!d || d.done) return;
    d.done = true;
    for (const other of d.aside) {
      if (d.yard.piles.where(other)?.index === d.from && d.yard.crane.cancel(other)) this.restack.delete(other);
    }
    this.reconcile();
  }

  /** A crate gone from the factory: out of every pile, move and dig. */
  private forget(id: string): void {
    for (const yard of Object.values(this.yards)) yard.piles.remove(id);
    this.restack.delete(id);
    for (const d of this.digs.values()) d.aside = d.aside.filter((o) => o !== id);
    this.endDig(id);
    this.digs.delete(id);
    this.reconcile();
  }

  /**
   * A crane has lifted a crate off a pile: it leaves the pile, held at the level it was at. A crate being dug out has
   * gone from its pile, so its dig is over.
   */
  private liftOff(): void {
    for (const yard of Object.values(this.yards)) {
      const id = yard.crane.holding;
      const w = id ? yard.piles.where(id) : undefined;
      const s = id ? this.sprites.get(id) : undefined;
      if (!id || !w || !s) continue;
      s.lift = w.level;
      yard.piles.remove(id);
      const move = this.restack.get(id);
      if (move) s.dropOn = { yard: yard.name, index: move.to };
      this.endDig(id);
    }
  }

  /** A crane has set a crate down on a yard pile: it is on top of it now (and any trip after sets off from there). */
  private setDown(yard: Yard, id: string, s: Sprite, index: number): void {
    this.restack.delete(id);
    const i = yard.piles.push(id, index);
    Object.assign(s, { ...yard.piles.centres[i], lift: yard.piles.stacks[i].length - 1, dropOn: undefined });
    if (yard === this.yards.storage) {
      const here = { zone: 'storage' as const, slot: i };
      s.currentTo = here;
      if (s.next) s.next = { path: travel(here, s.next.to), to: s.next.to };
    }
    this.reconcile();
  }

  /**
   * Whether a yard's crane may start a job for a crate: never to lift one off from under another; while a dig goes on,
   * never to set one down on the pile its crates are set aside on, nor (once the dug crate has gone) on the pile it was
   * dug out of, until they are back.
   */
  private pileFree(to: Point, id: string): boolean {
    const yard = this.yardOf(id);
    if (yard && !yard.piles.onTop(id)) return false;
    if (this.heldBy(id)) return true;
    // A crate is never picked up to move it between piles onto one waiting to leave the yard: that one would only have
    // to be dug out from under it. (Once in the claw it lands, or the crane would hold it against the one it waits for.
    // Crates arriving from outside go where the server puts them: waiting for one there to leave could stand off
    // against it on the belt or in the tube.)
    const move = this.restack.get(id);
    const index = move ? move.yard.piles.indexAt(to) : -1;
    if (move && index >= 0 && move.yard.piles.stacks[index].some((o) => o !== id && move.yard.home(o) === undefined)) return false;
    return ![...this.digs.values()].some((d) => {
      if (d.aside.includes(id)) return false;
      const index = d.yard.piles.indexAt(to);
      return index === d.to || (d.done && index === d.from);
    });
  }

  /**
   * Every crate resting on a pile that isn't its own (set aside while another was dug out, or moved to another spot by
   * the server) is carried to its own pile by the yard's crane once nothing is on top of it; buried, it is dug out
   * first. Crates set aside for a dig still going on stay put. Run whenever piles or the server's spots change.
   */
  private reconcile(): void {
    // A move whose crane job was called off (rerouted, or the crate left) is forgotten.
    for (const id of [...this.restack.keys()]) if (!this.moving(id)) this.restack.delete(id);
    // A dig is over once every crate set aside that belongs back on the pile is back.
    for (const [id, d] of this.digs) {
      const back = (o: string) => !this.sprites.has(o) || d.yard.home(o) !== d.from || d.yard.piles.where(o)?.index === d.from;
      if (d.done && d.aside.every(back)) this.digs.delete(id);
    }
    // A dig going on carries on: crates on top whose moves were called off go aside again, and a crate dug out only
    // to go to its own pile goes there once it is on top (one leaving the yard goes with its own trip).
    for (const [id, d] of this.digs) {
      if (d.done || !this.liftable(d.yard, id)) continue;
      const home = d.yard.home(id);
      const at = d.yard.piles.where(id)?.index;
      if (home !== undefined && at !== undefined && home !== at && !this.moving(id)) this.moveTo(d.yard, id, home);
    }
    for (const yard of Object.values(this.yards)) {
      const stay = new Set([...this.digs.entries()].filter(([, d]) => d.yard === yard && !d.done).flatMap(([id, d]) => [id, ...d.aside]));
      const misplaced = (id: string, index: number) => this.restack.has(id) || (yard.home(id) ?? index) !== index;
      for (const [index, stack] of yard.piles.stacks.entries()) {
        for (let level = stack.length - 1; level >= 0; level--) {
          const id = stack[level];
          const home = yard.home(id);
          if (stay.has(id) || this.heldBy(id) || this.gantryJobs.has(id)) continue;
          // Moving off a pile it has since been buried in: called off until it is on top again.
          if (this.restack.has(id) && level < stack.length - 1 && yard.crane.cancel(id)) this.restack.delete(id);
          if (this.restack.has(id) || home === undefined || home === index) continue;
          // Under crates that are leaving anyway: it waits for them rather than digging.
          if (stack.slice(level + 1).some((o) => misplaced(o, index))) continue;
          if (this.liftable(yard, id)) this.moveTo(yard, id, home);
        }
      }
    }
  }

  /** The warehouse spot the server placed an archived crate on. */
  private warehouseSpot(id: string): number | undefined {
    const p = this.crates.get(id)?.placement;
    return p?.area === 'warehouse' ? p.slot : undefined;
  }

  /** Called when the view should follow a crate through the tube (set by main so the UI updates too). */
  onFollow?: (where: 'factory' | 'warehouse') => void;

  /** The simulation's live state, for tests and debugging. Not for the UI: it reads crates through setCrates(). */
  inspect() {
    return {
      sprites: this.sprites,
      gantryJobs: this.gantryJobs as ReadonlyMap<string, GantryJob>,
      cranes: this.cranes,
      gantry: this.gantry,
      yards: this.yards as Readonly<Record<YardName, { readonly crane: Crane; readonly piles: Piles }>>,
      tube: this.tube,
      drawOrder: () => this.drawOrder(),
      pileOffset: (s: Sprite) => this.pileOffset(s),
      covered: (s: Sprite) => this.covered(s),
      beltOffset: this.beltOffset as ReadonlyMap<string, number>,
    };
  }
  /**
   * What the 3D view draws: every crate's spot on the floor, what it stands on, its pile level and how far a crane
   * has lifted it, plus the machinery that moves.
   */
  view(): SceneView {
    const q = this.highlight.trim().toLowerCase();
    const crates: ViewCrate[] = [];
    for (const [id, s] of this.drawOrder()) {
      const c = this.crates.get(id);
      if (!c) continue;
      const holder = this.heldBy(id);
      const moving = s.path.length > 0 || !!s.next;
      let at: Point = { x: s.x, y: s.y };
      let level = 0;
      const pile = holder ? undefined : this.pileOf(id);
      if (pile) {
        at = pile.yard.piles.centres[pile.index];
        level = pile.level;
      } else if (s.phase === 'tube' && !holder) {
        level = 0;
      } else if (!holder) {
        level = s.lift ?? this.pileLevel(id, s);
      } else {
        // On a crane: the level it was lifted off, until it is over the pile it goes to; then the level it lands at there.
        const onto = s.dropOn && this.yards[s.dropOn.yard].piles;
        const c = onto && onto.centres[s.dropOn!.index];
        const over = !!c && Math.abs(c.x - at.x) < 1 && Math.abs(c.y - at.y) < 1;
        level = over ? onto!.stacks[s.dropOn!.index].length : (s.lift ?? 0);
      }
      const near = (p: Point) => Math.abs(p.x - at.x) < 2 && Math.abs(p.y - at.y) < 2;
      const overMouth = !!holder && this.overMouth(at);
      const onGantry = !!holder && (this.gantryJobs.has(id) || this.restack.has(id)) && !overMouth;
      const trip = this.tube.trip?.id === id && s.phase === 'tube' && !holder ? this.tube.trip : undefined;
      const stands: ViewCrate['stands'] = trip
        ? 'tube'
        : overMouth
          ? 'mouth'
          : onGantry || s.phase === 'yard' || NET.storage.slots.some((slot) => near(slot.pos))
            ? 'floor'
            : 'belt';
      const parked = !moving && !holder;
      crates.push({
        id,
        crate: c,
        x: at.x,
        y: at.y,
        level,
        lift: holder ? holder.lift : 0,
        stands,
        phase: s.phase,
        moving,
        held: !!holder,
        covered: pile ? pile.level < pile.yard.piles.stacks[pile.index].length - 1 : parked && !away(s) && this.covered(s),
        under: pile ? pile.level : parked && s.phase === 'floor' ? this.restingPileMates(s).filter((o) => o.pileRank > s.pileRank).length : 0,
        faded: !!q && s.phase === 'yard' && !matches(c, q),
        found: !!q && s.phase === 'yard' && matches(c, q),
        falling: (s.falling ?? 0) / HOPPER_FALL,
        tube: trip && { u: trip.d / Tube.length, to: trip.to },
        heading: holder ? undefined : this.headingOf(s),
      });
    }
    return {
      crates,
      cranes: { storage: this.cranes.storage, freight: this.cranes.freight, gantry: this.gantry },
      tube: this.tube,
      machines: this.machineStates().map((m) => ({ pos: m.pos, crate: m.crate, mode: modeOf(m.crate), asked: awaitingReply(m.crate) })),
      travelled: (track, section) => this.beltOffset.get(sectionKey(track, section)) ?? 0,
      camX: this.camX,
      archivedCount: this.archivedCount,
      now: this.now(),
    };
  }

  private overMouth(p: Point): boolean {
    return Object.values(TUBE.mouths).some((m) => Math.abs(p.x - m.x) < CRATE_W / 2 && Math.abs(p.y - m.y) < CRATE_H / 2);
  }

  /** A recalled crate shot out of the warehouse while you watched; follow it once it crosses the page edge. */
  private followHome: string | null = null;
  /** Counts crates coming to rest (see Sprite.settled). */
  private arrivals = 0;

  panTo(where: 'factory' | 'warehouse'): void {
    this.camTarget = where === 'factory' ? 0 : WAREHOUSE_X;
  }

  /** Whether a point (world coordinates) is on the tube, between its mouths. */
  onTube(p: Point): boolean {
    const { factory, warehouse } = TUBE.mouths;
    return p.x > factory.x - 30 && p.x < warehouse.x + 30 && Math.abs(p.y - factory.y) < 30;
  }

  get onWarehouse(): boolean {
    return this.camTarget === WAREHOUSE_X;
  }

  /** The crates on the same yard pile as this one, top first. */
  stackOf(id: string): string[] {
    const p = this.pileOf(id);
    return p ? [...p.yard.piles.stacks[p.index]].reverse() : [id];
  }

  /** The way the belt a crate is riding runs under it, if it is riding one. */
  private headingOf(s: Sprite): number | undefined {
    const target = s.path[0] ?? s.next?.path[0];
    if (!target?.track || target.crane) return undefined;
    // Across a short span: a path can have zero-length steps, which have no direction of their own.
    const t = target.track;
    const at = t.project(s);
    const a = t.at(at - 1);
    const b = t.at(at + 1);
    return Math.atan2(b.y - a.y, b.x - a.x);
  }

  private place(c: CrateView, to: SlotRef, instant: boolean, pileRank: number, pileSize: number): void {
    let s = this.sprites.get(c.id);
    if (!s && to.slot < 0 && to.zone === 'intake') {
      // New, with no place on the intake belt yet: it waits in the hopper.
      s = { x: HOPPER_DROP.x, y: HOPPER.y + HOPPER.h / 2, at: to, currentTo: to, path: [], phase: 'floor', pileRank, pileSize, falling: HOPPER_FALL, inHopper: true };
      this.sprites.set(c.id, s);
      return;
    }
    if (!s && to.slot < 0 && instant) {
      // Already riding the loop when the page loads, spaced out along it.
      const riders = [...this.sprites.values()].filter((o) => o.currentTo.slot < 0 && !o.inHopper).length;
      const at = (NET[to.zone].exitLoopS + riders * 2 * REACH_X) % LOOP.total;
      s = { ...LOOP.at(at), at: to, currentTo: to, path: fromLoop(at, to), phase: 'floor', pileRank, pileSize };
      this.sprites.set(c.id, s);
      return;
    }
    if (!s) {
      const pos = to.slot < 0 ? LOOP.at(NET[to.zone].exitLoopS) : slotAt(to).pos;
      if (instant) {
        s = { ...pos, at: to, currentTo: to, path: [], phase: 'floor', pileRank, pileSize };
      } else if (c.reactivationCount > 0) {
        s = { x: FREIGHT.mouth.x, y: FREIGHT.mouth.y, at: to, currentTo: to, path: travel({ zone: 'freight', slot: 0 }, to), phase: 'floor', pileRank, pileSize };
      } else {
        s = { x: HOPPER_DROP.x, y: HOPPER.y + HOPPER.h / 2, at: to, currentTo: to, path: fromHopper(to), phase: 'floor', pileRank, pileSize, falling: HOPPER_FALL };
      }
      this.sprites.set(c.id, s);
      return;
    }
    if (away(s)) {
      // In the warehouse or the tube: it comes home through the tube first (see updateTube()).
      s.at = to;
      s.homeward = true;
      s.pileRank = pileRank;
      s.pileSize = pileSize;
      return;
    }
    if (s.phase === 'toFreight' && this.tube.trip?.id === c.id && this.heldBy(c.id)) {
      // Already on the crane to the tube: it goes through to the warehouse and comes straight back.
      s.at = to;
      s.homeward = true;
      s.pileRank = pileRank;
      s.pileSize = pileSize;
      return;
    }
    if (s.phase === 'toFreight') {
      // Still on its way to freight: just turn it round (giving up the tube, if it had it).
      if (this.tube.trip?.id === c.id) this.abortTrip(c.id);
      s.phase = 'floor';
    }
    s.pileRank = pileRank;
    s.pileSize = pileSize;
    if (to.zone === 'storage' && this.yards.storage.piles.where(c.id)) {
      // On a storage pile and staying in storage: the yard's crane moves it to its spot if that changed (see
      // reconcile), and any trip out it was waiting to start is called off.
      if (s.path.length || s.next) {
        if (!this.restack.has(c.id)) this.cranes.storage.cancel(c.id);
        this.release(`crane:${c.id}`);
        this.endDig(c.id);
      }
      Object.assign(s, { at: to, currentTo: to, path: [], next: undefined });
      return;
    }
    if (s.at.zone !== to.zone || s.at.slot !== to.slot) this.go(s, to);
  }

  /** Where a crane should set a crate down. Onto a storage spot, it is carried onto that pile (see dropOn). */
  private dropPoint(s: Sprite, p: Point): Point {
    const index = this.yards.storage.piles.indexAt(p);
    if (index >= 0) s.dropOn = { yard: 'storage', index };
    return p;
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

  /**
   * The route with the hop into the crane yard it is bound for (from waypoint `from` on) left out, riding on past the
   * yard to `to` instead, when that yard's crane gives up the job. Undefined when there is no such hop ahead.
   */
  private ridePast(s: Sprite, to: SlotRef, from: number): Waypoint[] | undefined {
    if (s.currentTo.zone === to.zone || s.currentTo.slot < 0) return undefined;
    const into = slotAt(s.currentTo);
    if (into.kind !== 'crane') return undefined;
    const craneAt = s.path.findIndex((w, i) => i >= from && w.crane === s.currentTo.zone && w.x === into.pos.x && w.y === into.pos.y);
    if (craneAt < 0) return undefined;
    const kept = s.path.slice(0, craneAt);
    const onward = onwardFrom(s.currentTo.zone, into.pickupS, to);
    if (!joins(s, kept, onward) || !this.craneFor(s.currentTo.zone).cancel(this.idOf(s))) return undefined;
    return [...kept, ...onward];
  }

  /**
   * A crate resting on a place to wait gives way to any crate it holds up (crates reach the zone in whatever order the
   * loop brings them, not the order they were given spots): it rides on along its zone's belt, round the loop and back
   * to its place.
   */
  private giveWay(blocked: Set<string>): void {
    for (const id of blocked) {
      for (const o of this.lastBlockers.get(id) ?? []) {
        const w = this.sprites.get(o);
        if (!w || w.path.length || w.next || this.heldBy(o) || w.phase !== 'floor' || w.at.slot < NET[w.at.zone].slots.length) continue;
        const place = slotAt(w.at);
        if (place.kind !== 'track' || w.at.zone === 'intake') continue;
        w.path = onwardFrom(w.at.zone, place.s, w.at);
        w.currentTo = w.at;
      }
    }
  }

  /**
   * A crate riding the loop with no place yet: given one, it turns off for it from the loop (once it is on it); until
   * then it keeps riding, a lap at a time.
   */
  private rideOn(s: Sprite): void {
    if (s.currentTo.slot >= 0 || s.inHopper) return;
    const i = s.path.findIndex((w) => w.track === LOOP);
    if (s.at.slot < 0) {
      s.currentTo = s.at;
      const last = s.path[s.path.length - 1];
      if (s.path.length < 3 && (!last || last.track === LOOP)) s.path.push(...fromLoop(LOOP.project(last ?? s), s.at).slice(1));
      return;
    }
    if (i < 0 && s.path.length) return;
    const kept = i <= 0 ? [] : s.path.slice(0, i);
    const onward = fromLoop(LOOP.project(i <= 0 ? s : s.path[i]), s.at);
    if (joins(s, kept, onward)) Object.assign(s, { path: [...kept, ...onward], next: undefined, currentTo: s.at });
  }

  private go(s: Sprite, to: SlotRef): void {
    const same = (a: SlotRef, b: SlotRef) => a.zone === b.zone && a.slot === b.slot;
    const id = this.idOf(s);
    if (s.inHopper) {
      // Waiting in the hopper: it comes out once it has a place (anywhere but intake, it rides on through).
      s.at = to;
      if (to.slot >= 0 || to.zone !== 'intake') Object.assign(s, { inHopper: false, currentTo: to, path: fromHopper(to), next: undefined });
      return;
    }
    if (s.currentTo.slot < 0) {
      // Riding the loop: it turns off for its new place as soon as it can (see rideOn).
      s.at = to;
      this.rideOn(s);
      return;
    }
    // Waiting for a crane to lift it: the job is called off first. If the crane is already at it (or holding it), the
    // lift goes ahead and the crate sets off from where it is put down.
    const waitingFor = s.path[0]?.crane;
    if (this.heldBy(id) || (waitingFor && !this.craneFor(waitingFor).cancel(id))) {
      // Being lifted out of a yard onto its belt: it sets off from there for the new place instead.
      const drop = s.path[0];
      const out = drop?.crane ? NET[drop.crane].slots.find((k) => k.kind === 'crane') : undefined;
      if (out?.kind === 'crane' && !same(s.currentTo, to) && Math.hypot(drop.x - out.drop.x, drop.y - out.drop.y) < 1) {
        Object.assign(s, { path: [drop, ...onwardFrom(drop.crane!, out.dropS, to)], next: undefined, currentTo: to, at: to });
        return;
      }
      // Bound for a crane yard further on (a crate turned round on its way to the tube): it rides past that yard.
      const past = same(s.currentTo, to) ? undefined : this.ridePast(s, to, 1);
      if (past) {
        s.path = past;
        s.next = undefined;
        s.currentTo = to;
        s.at = to;
        return;
      }
      s.next = same(s.currentTo, to) ? undefined : { path: travel(s.currentTo, to), to };
      s.at = to;
      return;
    }
    if (waitingFor) this.release(`crane:${id}`);
    // On a storage pile: it sets off from the pile it is on.
    const pile = this.yards.storage.piles.where(id);
    if (pile) {
      const from = { zone: 'storage' as const, slot: pile.index };
      Object.assign(s, { path: same(from, to) ? [] : travel(from, to), next: undefined, currentTo: to, at: to });
      return;
    }
    // Riding up the dock's entrance and sent out of the dock (or round the loop): it leaves down the next chute ahead
    // (its spot may already be someone else's, resting there).
    const entrance = NET.dock.track;
    const along = entrance.project(s);
    const onEntrance = Math.hypot(entrance.at(along).x - s.x, entrance.at(along).y - s.y) < 2;
    if ((to.zone !== 'dock' || to.slot < 0) && onEntrance && s.currentTo.zone === 'dock' && s.path.length) {
      const out = leaveDockFrom(along, to);
      if (joins(s, [], out)) {
        Object.assign(s, { path: out, next: undefined, currentTo: to, at: to });
        return;
      }
    }
    // No place for it yet: once the trip it is on ends, it rides round the loop (see rideOn).
    if (to.slot < 0) {
      if (!s.path.length && !s.next) Object.assign(s, { path: travel(s.currentTo, to), currentTo: to });
      else s.next = { path: travel(s.currentTo, to), to };
      s.at = to;
      return;
    }
    // Waiting at a yard's pickup to be lifted in, and given another spot in the same yard: lifted to that one instead.
    const yardSpot = slotAt(to);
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
    // On the way to an assembler but not turned off for it yet: it carries on along the belt instead (once it has
    // turned off it goes through, as the branch only leads into the machine).
    const into = s.currentTo.slot >= 0 ? slotAt(s.currentTo) : undefined;
    const turnOff = into?.kind === 'stub' && !same(s.currentTo, to) ? s.path.findIndex((w) => w.track === into.in) : -1;
    if (into?.kind === 'stub' && turnOff > 0) {
      const kept = s.path.slice(0, turnOff);
      const rest = onwardFrom(s.currentTo.zone, into.divergeS, to);
      if (joins(s, kept, rest)) {
        Object.assign(s, { path: [...kept, ...rest], next: undefined, currentTo: to, at: to });
        return;
      }
    }
    // On the way into a crane yard (storage or freight) but not craned in yet: skip the hop and ride on.
    const past = this.ridePast(s, to, 0);
    if (past) {
      this.release(`crane:${id}`);
      s.path = past;
      s.dropOn = undefined;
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

  /** The belt cell under a crate standing on a belt (not held by a crane, not in the tube or warehouse). */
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
   * Whether `who` may hold `cell`: nobody else stands on or holds a conflicting cell. Crates resting on the crane yard
   * spot a crate is heading for are its pile (it lands on top); on a belt a spot holds one crate. A crate already
   * touching another may always move away from where that one stands.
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
          const yardSpot = me.currentTo.slot >= 0 && slotAt(me.currentTo).kind === 'crane';
          if (yardSpot && resting && other.phase === 'floor' && other.at.zone === me.currentTo.zone && other.at.slot === me.currentTo.slot) continue;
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
    this.giveWay(blocked);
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
      if (s.inHopper) continue;
      if (s.falling) {
        s.falling = Math.max(0, s.falling - dt);
        continue;
      }
      if (!s.path.length && s.next && s.next.to.slot < 0) {
        s.path = s.next.path;
        s.currentTo = s.next.to;
        s.next = undefined;
      }
      this.rideOn(s);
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
          // Wait (belt stopped) until the crane comes over, picks the crate up and sets it down (or drops it into the
          // tube, once the tube is free for it: see free() below).
          // Off a pile only from the top: a buried crate is dug out first.
          const yard = this.yardOf(id);
          // A move to another pile it was waiting for is called off: it is leaving the yard.
          if (yard && this.restack.has(id) && yard.crane.cancel(id)) this.restack.delete(id);
          if (yard && (this.restack.has(id) || !this.liftable(yard, id))) break;
          this.craneFor(p.crane).request(id, this.dropPoint(s, p));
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
      // Waiting for a crane, or on one, a crate keeps the height it was at when picked up (it is lifted from there).
      if (!this.heldBy(id) && !s.path[0]?.crane) {
        const level = this.pileLevel(id, s);
        const lift = s.lift ?? level;
        s.lift = Math.abs(level - lift) <= dt * 8 ? level : lift + Math.sign(level - lift) * dt * 8;
      }
      const resting = !s.path.length && !s.next && !this.heldBy(id);
      if (this.heldBy(id) || s.x !== was.x || s.y !== was.y) s.settled = undefined;
      else if (resting && s.settled === undefined) {
        s.settled = ++this.arrivals;
      }
      if (s.phase === 'toFreight' && !s.path.length && !s.next && !this.heldBy(id) && this.tube.trip?.id === id) {
        // Dropped into the tube's mouth: it falls in (and is no longer part of any factory pile).
        s.phase = 'tube';
        s.pileRank = 0;
        s.pileSize = 1;
        this.tube.load(id);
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
        if (!s) return;
        const { storage } = this.yards;
        const move = this.restack.get(id);
        if (move?.yard === storage) return this.setDown(storage, id, s, move.to);
        const p = s.path[0]?.crane ? s.path.shift() : undefined;
        const index = p ? storage.piles.indexAt(p) : -1;
        if (index >= 0) this.setDown(storage, id, s, index);
      },
      free: (to: Point, except: string) => {
        if (!this.pileFree(to, except)) return false;
        // Into the tube: only once the tube is free to take it all the way to the warehouse.
        if (to.x === TUBE.mouths.factory.x && to.y === TUBE.mouths.factory.y) return this.reserveTrip(except, 'warehouse');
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
        // Onto a pile: it goes on top (see pileFree).
        if (this.yards.storage.piles.indexAt(to) >= 0) return true;
        return ![...this.sprites.entries()].some(([oid, o]) => {
          if (oid === except || this.heldBy(oid) || away(o)) return false;
          // (Belt spots are claimed above.) A crate passing by on a belt is not in the way; only one sitting there is.
          if ((o.path.length || o.next) && !o.path[0]?.crane) return false;
          return Math.abs(o.x - to.x) < CRATE_W - 6 && Math.abs(o.y - to.y) < CRATE_H - 6;
        });
      },
      ready: (id: string) => this.caughtReady(id),
      letGo: (id: string) => this.catcherWaiting(id),
    };
    for (const crane of Object.values(this.cranes)) crane.update(dt, crates);
    this.updateTube(dt);
    this.liftOff();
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
   * Takes the tube for a crate a crane is about to bring to one of its mouths, so the crane at the far end can come
   * and wait to catch it. A crate heading home will be set down on the freight station's belt, so that spot is
   * claimed now too, or it waits.
   */
  private reserveTrip(id: string, to: TubeEnd): boolean {
    const trip = this.tube.trip;
    if (trip) return trip.id === id;
    if (to === 'factory') {
      const cell = cellNear(FREIGHT.transfer)!;
      const who = `crane:${id}`;
      if (!this.cellFree(cell, who, this.owners())) return false;
      this.claims.set(who, new Set([cell]));
      this.cranes.freight.request(id, FREIGHT.transfer, { from: TUBE.mouths.factory });
    } else {
      const { piles } = this.yards.warehouse;
      const index = Math.min(this.warehouseSpot(id) ?? piles.lowest(), SPOTS.length - 1);
      this.sprites.get(id)!.dropOn = { yard: 'warehouse', index };
      this.gantryJobs.set(id, 'store');
      this.gantry.request(id, piles.centres[index], { from: TUBE.mouths.warehouse });
    }
    return this.tube.reserve(id, to);
  }

  /** Gives up a trip no crane has picked its crate up for yet: the far crane stops waiting, and any place kept for it goes. */
  private abortTrip(id: string): void {
    const trip = this.tube.trip;
    if (trip?.id !== id || trip.state !== 'reserved') return;
    this.tube.clear();
    if (trip.to === 'warehouse') {
      this.gantry.cancel(id);
      this.gantryJobs.delete(id);
      const s = this.sprites.get(id);
      if (s) s.dropOn = undefined;
    } else {
      this.cranes.freight.cancel(id);
      this.release(`crane:${id}`);
      this.gantryJobs.delete(id);
    }
  }

  /** Whether a crate a crane waits to catch over a mouth has shot out of it. */
  /** Whether a crate bound for the tube may be let go over its mouth: only once the far crane waits to catch it. */
  private catcherWaiting(id: string): boolean {
    const trip = this.tube.trip;
    if (trip?.id !== id || trip.state !== 'reserved') return true;
    return (trip.to === 'warehouse' ? this.gantry : this.cranes.freight).waitingFor === id;
  }
  private caughtReady(id: string): boolean {
    return this.tube.trip?.id === id && this.tube.trip.state === 'out';
  }

  /**
   * The tube and the warehouse gantry. A crate in the tube is fired once the crane at the far end is waiting over the
   * mouth, and is caught as it shoots out: the gantry stacks it, or the freight crane sets it on the belt home. Crates
   * brought back are fetched off their stacks and dropped into the warehouse mouth.
   */
  private updateTube(dt: number): void {
    const tube = this.tube;
    tube.update(dt);
    const trip = tube.trip;
    const s = trip && this.sprites.get(trip.id);
    if (trip && !s) tube.clear();
    else if (trip && s) {
      const catcher = trip.to === 'warehouse' ? this.gantry : this.cranes.freight;
      if (s.phase === 'tube' && !this.heldBy(trip.id)) Object.assign(s, tube.where());
      if (trip.state === 'out' && catcher.holding === trip.id) {
        tube.clear();
        this.caught(trip.id, s, trip.to);
      }
    }
    for (const [id, s] of this.sprites) {
      if (s.phase !== 'yard' || !s.homeward || this.restack.has(id) || this.heldBy(id)) continue;
      // Off its pile only from the top: a buried crate is dug out first.
      if (!this.liftable(this.yards.warehouse, id) || this.gantryJobs.has(id)) continue;
      this.gantryJobs.set(id, 'fetch');
      this.gantry.request(id, TUBE.mouths.warehouse);
    }
    const followed = this.followHome ? this.sprites.get(this.followHome) : undefined;
    if (!followed || !this.onWarehouse) this.followHome = null;
    else if (followed.x < WAREHOUSE_X) {
      this.followHome = null;
      this.onFollow?.('factory');
    }

    const mouth = TUBE.mouths.warehouse;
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
        if (job === 'fetch') {
          // Let go over the mouth: it falls into the tube for home.
          s.phase = 'tube';
          tube.load(id);
          if (this.onWarehouse) this.followHome = id;
          return;
        }
        const { warehouse } = this.yards;
        this.setDown(warehouse, id, s, this.restack.get(id)?.to ?? s.dropOn?.index ?? warehouse.piles.indexAt(s));
      },
      // Into the tube: only once the tube is free to take it all the way home.
      free: (to, id) => this.pileFree(to, id) && (to.x !== mouth.x || to.y !== mouth.y || this.reserveTrip(id, 'factory')),
      ready: (id) => this.caughtReady(id),
      letGo: (id) => this.catcherWaiting(id),
    });
  }

  /** A crate shot out of the tube is in a crane's magnet: in the warehouse it goes on its stack; home, onto the belt. */
  private caught(id: string, s: Sprite, at: TubeEnd): void {
    if (at === 'warehouse') {
      s.phase = 'yard';
      return;
    }
    const freight = { zone: 'freight' as const, slot: 0 };
    if (this.crates.get(id)?.archived) {
      // Archived again on the way home: set down on the belt, it goes straight back into the tube.
      Object.assign(s, { phase: 'toFreight', homeward: false, at: freight, currentTo: freight, path: [{ ...FREIGHT.transfer, crane: 'freight' }, { ...FREIGHT.mouth, crane: 'freight' }], next: undefined });
      return;
    }
    // Set down on the belt, it carries on to its spot.
    Object.assign(s, { phase: 'floor', homeward: false, currentTo: s.at, path: travel(freight, s.at).slice(1), next: undefined });
  }

  private drawOrder(): [string, Sprite][] {
    const key = ([id, s]: [string, Sprite]) => {
      // Piled in a yard: bottom crate first, so higher crates draw over lower ones.
      const pile = this.heldBy(id) ? undefined : this.pileOf(id);
      if (pile) return pile.yard.piles.centres[pile.index].y + pile.level * 0.01;
      // Crates resting in a factory pile share its spot's depth, so the pile's own order (last placed in front) decides.
      const resting = s.phase === 'floor' && !s.path.length && !s.next && !this.heldBy(id);
      return resting && s.at.slot >= 0 ? slotAt(s.at).pos.y : s.y;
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
    const pile = this.pileOf(this.idOf(s));
    if (pile) return pile.level < pile.yard.piles.stacks[pile.index].length - 1;
    return s.pileRank > 0 && this.restingPileMates(s).some((o) => o.pileRank < s.pileRank);
  }

  /** How high in its pile a crate should sit, in levels (0 = on the floor): in a yard, its place in its pile. */
  private pileLevel(id: string, s: Sprite): number {
    const pile = this.pileOf(id);
    if (pile) return pile.level;
    const moving = s.path.length > 0 || !!s.next;
    // Only crates parked in a factory pile spot stack up; archived crates (tube, warehouse) never do.
    // Rank 0 is the crate placed last, on top: the pile rises from the first one placed, however high it gets.
    return moving || away(s) ? 0 : Math.max(0, s.pileSize - 1 - s.pileRank);
  }

  private machineStates(): { pos: Point; crate?: CrateView }[] {
    return NET.working.slots.map((slot, index) => {
      const entry = [...this.sprites.entries()].find(([, s]) => s.phase === 'floor' && s.at.zone === 'working' && s.at.slot === index && s.pileRank === 0 && !s.path.length && !s.next);
      return { pos: slot.pos, crate: entry ? this.crates.get(entry[0]) : undefined };
    });
  }

  private pileOffset(s: Sprite): Point {
    const k = s.lift ?? this.pileLevel(this.idOf(s), s);
    return { x: s.x - k * 6, y: s.y - k * 6 };
  }

  private now(): number {
    return this.serverNow + (Date.now() - this.clientAtSync);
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