import { FREIGHT } from './belts';
import { type Point, W } from './layout';

/** The tube's two ends: the freight station in the factory, and the warehouse (the page to its right). */
export type TubeEnd = 'factory' | 'warehouse';

/**
 * The pneumatic tube between the freight station and the warehouse. Each end is an upturned elbow: a crane drops a
 * crate into its open mouth, and at the other end the crate shoots up out of the mouth into the magnet of a crane
 * waiting over it. The sending crane only lets go once that crane is waiting, so a crate never stops in the tube.
 */
export const TUBE = {
  mouths: { factory: FREIGHT.mouth, warehouse: { x: W + 215, y: FREIGHT.mouth.y } } as Record<TubeEnd, Point>,
  /** Travel through each elbow, between the air over its mouth and the straight run, px. */
  bend: 60,
  /** A crate falls into a mouth with this pull, px/s². */
  fall: 900,
  /** Along the straight run, crates get up to this speed, px/s, at this rate, px/s². */
  speed: 380,
  accel: 520,
  /**
   * Climbing the far elbow slows a crate down steadily to this speed, px/s, as it comes out of the mouth: it only just
   * makes it up to the crane, with a little push from the air behind it.
   */
  out: 70,
};

/**
 * One crate's trip through the tube, from when a crane takes it on for the tube until it is caught at the far end.
 * 'reserved': a crane is bringing it to the mouth. 'dropping': let go over the mouth, falling into the elbow.
 * 'flying': fired from the bottom of the elbow without stopping. 'out': shot out of the far mouth.
 */
export interface Trip {
  id: string;
  to: TubeEnd;
  state: 'reserved' | 'dropping' | 'flying' | 'out';
  /** Distance travelled along the trip, px: 0 over the sending mouth, `Tube.length` over the far one. */
  d: number;
  v: number;
}

/** The tube carries one crate at a time, so both cranes are free for that crate: the one sending it and the one catching it. */
export class Tube {
  trip: Trip | null = null;

  /** The whole trip, px: down one elbow, along the straight run, and up the other. */
  static get length(): number {
    return TUBE.bend * 2 + Math.abs(TUBE.mouths.warehouse.x - TUBE.mouths.factory.x);
  }

  /** How hard climbing the far elbow slows a crate, px/s²: from full speed to `TUBE.out` over the bend. */
  static get climb(): number {
    return (TUBE.speed ** 2 - TUBE.out ** 2) / (2 * TUBE.bend);
  }

  /** Takes the tube for a crate heading for `to`, unless it is carrying another. */
  reserve(id: string, to: TubeEnd): boolean {
    if (this.trip) return this.trip.id === id;
    this.trip = { id, to, state: 'reserved', d: 0, v: 0 };
    return true;
  }

  /** The crane has let the crate go over the mouth. */
  load(id: string): void {
    if (this.trip?.id === id && this.trip.state === 'reserved') this.trip.state = 'dropping';
  }

  clear(): void {
    this.trip = null;
  }

  update(dt: number): void {
    const t = this.trip;
    if (t?.state === 'dropping') {
      t.v += TUBE.fall * dt;
      t.d = Math.min(TUBE.bend, t.d + t.v * dt);
      if (t.d === TUBE.bend) t.state = 'flying';
    } else if (t?.state === 'flying') {
      const climbing = t.d > Tube.length - TUBE.bend;
      t.v = climbing ? Math.max(TUBE.out, t.v - Tube.climb * dt) : Math.min(TUBE.speed, t.v + TUBE.accel * dt);
      t.d = Math.min(Tube.length, t.d + t.v * dt);
      if (t.d === Tube.length) t.state = 'out';
    }
  }

  /** Where the crate on its trip is over the floor: above a mouth in the elbows, between them on the straight run. */
  where(): Point | undefined {
    const t = this.trip;
    if (!t) return undefined;
    const from = TUBE.mouths[t.to === 'warehouse' ? 'factory' : 'warehouse'];
    const to = TUBE.mouths[t.to];
    const u = Math.max(0, Math.min(1, (t.d - TUBE.bend) / (Tube.length - TUBE.bend * 2)));
    return { x: from.x + (to.x - from.x) * u, y: from.y };
  }
}
