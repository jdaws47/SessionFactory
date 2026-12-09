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
    // Settle times allow for a nine-spot dock, where crates stepping aside go round the loop one after another, and for
    // the warehouse crane's trips to the far end, where the warehouse fills from.
    for (const [count, every, archive, seconds] of [[12, 70, false, 320], [8, 240, false, 270], [16, 60, true, 400]] as const) {
      const r = runFloor(seed, count, every, { archive, seconds });
      if (r.stuck.length || r.misplaced.length || r.overlapFrames || r.worstJump >= 6 || r.offBelt || r.pileFault) {
        bad.push(`seed ${seed} ${count}/${every}: ${JSON.stringify({ stuck: r.stuck, misplaced: r.misplaced, overlapFrames: r.overlapFrames, worstPair: r.worstPair, worstJump: r.worstJump, offBelt: r.offBelt, pileFault: r.pileFault })}`);
      }
    }
  }
  expect(bad).toEqual([]);
});
