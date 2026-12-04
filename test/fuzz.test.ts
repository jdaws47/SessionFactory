import { expect, it } from 'vitest';
import { runFloor } from './floor';

/**
 * The long stress run for belt changes, skipped by default (a few minutes): seeds FROM..TO (default 1..90) on three
 * floors each. Run it with `FUZZ=1 npx vitest run test/fuzz.test.ts`, optionally with FROM and TO.
 */
it.skipIf(!process.env.FUZZ)('random floors never gridlock, overlap, jump, misplace a crate or move one off its belt', { timeout: 30 * 60_000 }, () => {
  const from = Number(process.env.FROM ?? 1);
  const to = Number(process.env.TO ?? 90);
  const bad: string[] = [];
  for (let seed = from; seed <= to; seed++) {
    for (const [count, every, archive, seconds] of [[12, 70, false, 170], [8, 240, false, 120], [16, 60, true, 190]] as const) {
      const r = runFloor(seed, count, every, { archive, seconds });
      if (r.stuck.length || r.misplaced.length || r.overlapFrames || r.worstJump >= 6 || r.offBelt) {
        bad.push(`seed ${seed} ${count}/${every}: ${JSON.stringify({ stuck: r.stuck, misplaced: r.misplaced, overlapFrames: r.overlapFrames, worstPair: r.worstPair, worstJump: r.worstJump, offBelt: r.offBelt })}`);
      }
    }
  }
  expect(bad).toEqual([]);
});
