import type { Point } from './layout';

/**
 * Piles of crates on a crane yard's spots, bottom first: the one model of stacking, for every yard (storage, the
 * warehouse). A crate is in a pile from when a crane sets it down there until a crane lifts it off; its level is its
 * place in the pile.
 */
export class Piles {
  readonly stacks: string[][];
  /** The pile each crate is in. */
  private index = new Map<string, number>();

  constructor(readonly centres: readonly Point[]) {
    this.stacks = centres.map(() => []);
  }

  /** Index of the spot at a point, or -1. */
  indexAt(p: Point): number {
    return this.centres.findIndex((c) => Math.abs(c.x - p.x) < 1 && Math.abs(c.y - p.y) < 1);
  }

  /** The lowest pile, the first on a tie. */
  lowest(): number {
    const h = Math.min(...this.stacks.map((s) => s.length));
    return this.stacks.findIndex((s) => s.length === h);
  }

  /** Puts a crate on top of a pile (the last one if the index is past the end). */
  push(id: string, index: number): number {
    this.remove(id);
    const i = Math.max(0, Math.min(index, this.stacks.length - 1));
    this.stacks[i].push(id);
    this.index.set(id, i);
    return i;
  }

  remove(id: string): void {
    const i = this.index.get(id);
    if (i === undefined) return;
    this.index.delete(id);
    this.stacks[i].splice(this.stacks[i].indexOf(id), 1);
  }

  where(id: string): { index: number; level: number } | undefined {
    const index = this.index.get(id);
    return index === undefined ? undefined : { index, level: this.stacks[index].indexOf(id) };
  }

  /** Whether nothing rests on this crate (false when it is in no pile). */
  onTop(id: string): boolean {
    const w = this.where(id);
    return !!w && w.level === this.stacks[w.index].length - 1;
  }
}
