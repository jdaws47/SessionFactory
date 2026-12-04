/**
 * Dev-only page (vite dev server: /snapshot.html[?seconds=25&view=warehouse]) that paints the made-up demo floor at
 * 1600x900 after letting it settle, for checking the art without the server. Sets document.title to "ready" when done.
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
const scene = new Scene();
scene.setCrates(demoCrates(), DEMO_NOW);
scene.panTo(params.get('view') === 'warehouse' ? 'warehouse' : 'factory');
for (let t = 0; t < seconds; t += 1 / 60) scene.update(1 / 60);

const world = new World3D(document.getElementById('world') as HTMLCanvasElement, { preserveDrawingBuffer: true });
world.setSize(W, H, 1);
const view = scene.view();
world.render(view, seconds * 1000, { hover: null, selected: null });
const overlay = (document.getElementById('floor') as HTMLCanvasElement).getContext('2d')!;
overlay.canvas.width = W;
overlay.canvas.height = H;
new Overlay().draw(overlay, world, view, seconds * 1000, { hover: null, selected: null, hopper: false });
// The overlay paints the platforms' titles onto the floor: render again so they show.
world.render(view, seconds * 1000, { hover: null, selected: null });
document.title = 'ready';
