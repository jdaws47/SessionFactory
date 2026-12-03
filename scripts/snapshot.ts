/**
 * Paints the factory floor headless to a PNG, to look at the art without a browser:
 *   npm run snapshot [-- <seconds> [out.png] [warehouse]]
 * A made-up floor (every zone in use, both kinds of jam) settles for `seconds` (default 25), then one frame is
 * painted to test/.tmp/snapshot.png. Nothing here talks to the server or reads real sessions.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from 'canvas';
import { assignPlacements } from '../src/server/placement';
import type { CrateView } from '../src/shared/types';

const seconds = Number(process.argv[2] ?? 25);
const out = path.resolve(process.argv[3] ?? 'test/.tmp/snapshot.png');
const view = process.argv[4] === 'warehouse' ? 'warehouse' : 'factory';

(globalThis as { document?: unknown }).document = {
  createElement: (tag: string) => {
    if (tag !== 'canvas') throw new Error(`snapshot: no <${tag}> here`);
    return createCanvas(1, 1);
  },
};

const { Scene } = await import('../web/scene');
const { W, H } = await import('../web/layout');
const { loadSprites } = await import('../web/sprites');
await loadSprites((src) => loadImage(fileURLToPath(src)) as unknown as Promise<CanvasImageSource>);

const NOW = 1_800_000_000_000;
const MIN = 60_000;
let n = 0;
function crate(label: string, zone: CrateView['zone'], over: Partial<CrateView> = {}): CrateView {
  const id = `snap-${n++}`;
  const since = NOW - (n + 1) * 7 * MIN;
  return { id, sessionIds: [id], cwd: '/clean-room', repo: 'clean-room', label, labelSource: 'auto', zone, zoneSince: since, turns: 3, startedAt: since - 30 * MIN, updatedAt: since, archived: false, archiveCount: 0, reactivationCount: 0, ...over };
}
const crates: CrateView[] = [
  crate('new session', 'intake'),
  crate('TF-735 warm runners', 'working', { jiraKey: 'TF-735', lastTool: 'Bash' }),
  crate('belt physics', 'working', { lastTool: 'Edit' }),
  crate('PORT-10675 merge', 'alert', { jiraKey: 'PORT-10675', alertReason: 'permission prompt' }),
  crate('axon review', 'alert', { alertReason: 'asked a question', asked: true }),
  crate('dicomweb v2', 'working', { lastTool: 'Read' }),
  crate('BIOBK-961 OOM', 'dock', { jiraKey: 'BIOBK-961' }),
  crate('qc viewer', 'dock'),
  crate('cohort orbital', 'dock'),
  crate('scheduler pin', 'dock'),
  crate('old spike', 'storage'),
  crate('wado rerun', 'storage'),
  crate('site data query', 'storage'),
  crate('shipped thing', 'dock', { archived: true, archivedAt: NOW - MIN }),
];
const placed = assignPlacements(crates, NOW);
const scene = new Scene();
scene.setCrates(
  crates.map((c) => ({ ...c, placement: placed.get(c.id) })),
  NOW,
);
scene.panTo(view);
for (let t = 0; t < seconds; t += 1 / 60) scene.update(1 / 60);

const canvas = createCanvas(W, H);
const ctx = canvas.getContext('2d');
scene.draw(ctx as unknown as CanvasRenderingContext2D, seconds * 1000, { hover: null, selected: null, terminals: true, pixelRatio: 1 });
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, canvas.toBuffer('image/png'));
console.log(out);
