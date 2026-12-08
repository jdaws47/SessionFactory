/**
 * Dev-only page (vite dev server: /snapshot.html[?seconds=25&view=warehouse]) that paints the made-up demo floor at
 * 1600x900 after letting it settle, for checking the art without the server. Sets document.title to "ready" when done.
 * With `ship` a crate in storage is archived after the floor has settled for 20s, and with `recall` the
 * shipped one is brought back then; `seconds` then counts on from that moment, to catch it on its way.
 */
import { demoCrates, DEMO_NOW } from './demo';
import { H, W } from './layout';
import { loadModels } from './models';
import { Overlay } from './overlay';
import { Scene } from './scene';
import { World3D } from './world3d';

const params = new URLSearchParams(location.search);
const seconds = Number(params.get('seconds') ?? 25);

await loadModels();
const world = new World3D(document.getElementById('world') as HTMLCanvasElement, { preserveDrawingBuffer: true });
world.setSize(W, H, 1);
const scene = new Scene();
/** One frame of the floor, with the crates turning as they would on the live page. */
const step = () => {
  scene.update(1 / 60);
  world.turnCrates(scene.view());
};
scene.setCrates(demoCrates(), DEMO_NOW);
scene.panTo(params.get('view') === 'warehouse' ? 'warehouse' : 'factory');
const ship = params.has('ship');
const recall = params.has('recall');
if (ship || recall) {
  for (let t = 0; t < 20; t += 1 / 60) step();
  scene.setCrates(
    demoCrates((c) => (ship && c.label === 'old spike' ? { ...c, archived: true, archivedAt: DEMO_NOW } : recall && c.label === 'shipped thing' ? { ...c, archived: false, reactivationCount: 1 } : c)),
    DEMO_NOW + 20_000,
  );
}
for (let t = 0; t < seconds; t += 1 / 60) step();

const view = scene.view();
world.render(view, seconds * 1000, { hover: null, selected: null });
const overlay = (document.getElementById('floor') as HTMLCanvasElement).getContext('2d')!;
overlay.canvas.width = W;
overlay.canvas.height = H;
new Overlay().draw(overlay, world, view, seconds * 1000, { hover: null, selected: null, hopper: false });
// The overlay paints the platforms' titles onto the floor: render again so they show.
world.render(view, seconds * 1000, { hover: null, selected: null });
document.title = 'ready';
