import '@xterm/xterm/css/xterm.css';
import type { FactoryState } from '../src/shared/types';
import { subscribe } from './api';
import { AREAS, H, HOPPER, inRect, type Point, W } from './layout';
import { CatchUp } from './catchup';
import { loadModels } from './models';
import { Overlay } from './overlay';
import { Scene } from './scene';
import { Ui } from './ui';
import { World3D } from './world3d';

await loadModels();
const world = new World3D(document.getElementById('world') as HTMLCanvasElement);
const overlay = new Overlay();
const canvas = document.getElementById('floor') as HTMLCanvasElement;
const stage = document.getElementById('stage')!;
const ctx = canvas.getContext('2d')!;
const scene = new Scene();
let state: FactoryState | null = null;
let hover: string | null = null;
let overHopper = false;
let scale = 1;

const ui = new Ui();

function resize(): void {
  const rect = stage.getBoundingClientRect();
  scale = Math.min(rect.width / W, rect.height / H);
  const dpr = window.devicePixelRatio || 1;
  canvas.style.width = `${W * scale}px`;
  canvas.style.height = `${H * scale}px`;
  canvas.width = Math.round(W * scale * dpr);
  canvas.height = Math.round(H * scale * dpr);
  ctx.setTransform(scale * dpr, 0, 0, scale * dpr, 0, 0);
  world.setSize(W * scale, H * scale, dpr);
  world.renderer.domElement.style.width = `${W * scale}px`;
  world.renderer.domElement.style.height = `${H * scale}px`;
}

/** The pointer in page px (the overlay's W x H frame). */
function onPage(e: MouseEvent): Point {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) / scale, y: (e.clientY - r.top) / scale };
}

/** The floor point under the pointer, for the train, the freight station and the hopper. */
function toFloor(e: MouseEvent): Point {
  return world.toFloor(onPage(e), 0);
}

/** Whether the pointer is on the hopper anywhere up its height (it stands tall, so the floor under it isn't enough). */
function onHopper(e: MouseEvent): boolean {
  return [0, 0.7, 1.4, 2.1, 2.7].some((h) => inRect(world.toFloor(onPage(e), h), HOPPER));
}

canvas.addEventListener('mousemove', (e) => {
  const p = toFloor(e);
  hover = overlay.hit(onPage(e)) ?? world.pick(onPage(e));
  overHopper = !hover && !!state?.features.terminals && onHopper(e);
  const overTarget = hover || overHopper || scene.onTrain(p) || inRect(p, AREAS.freight);
  canvas.style.cursor = overTarget ? 'pointer' : 'default';
  ui.showTooltip(hover ? (state?.crates.find((c) => c.id === hover) ?? null) : null, e.clientX, e.clientY);
});

canvas.addEventListener('mouseleave', () => {
  hover = null;
  overHopper = false;
  ui.showTooltip(null, 0, 0);
});

canvas.addEventListener('click', (e) => {
  const p = toFloor(e);
  const id = overlay.hit(onPage(e)) ?? world.pick(onPage(e));
  if (id && state?.crates.find((c) => c.id === id)?.archived) ui.openStack(scene.stackOf(id), e.clientX, e.clientY);
  else if (id) ui.select(id);
  // The train takes you across in either direction; the freight station leads to the warehouse.
  else if (scene.onTrain(p)) (scene.onWarehouse ? ui.showFactory() : ui.openWarehouse());
  else if (inRect(p, AREAS.freight)) ui.openWarehouse();
  else if (state?.features.terminals && onHopper(e)) ui.openNewSession();
  else ui.select(null);
});

let last = performance.now();

const catchUp = new CatchUp();
document.addEventListener('visibilitychange', () => (document.hidden ? catchUp.hidden(performance.now()) : catchUp.shown(performance.now())));
function frame(t: number): void {
  const dt = Math.min(0.1, (t - last) / 1000);
  last = t;
  scene.update(dt);
  catchUp.run((step) => scene.update(step));
  const view = scene.view();
  world.render(view, t, { hover, selected: ui.selectedId });
  ctx.clearRect(0, 0, W, H);
  overlay.draw(ctx, world, view, t, { hover, selected: ui.selectedId, hopper: overHopper });
  requestAnimationFrame(frame);
}

subscribe(
  (s) => {
    state = s;
    scene.setCrates(s.crates, s.now);
    ui.setState(s);
  },
  (up) => ui.setConnected(up),
);

// Sideways scroll or swipe pans between the factory and the warehouse.
canvas.addEventListener(
  'wheel',
  (e) => {
    const dx = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.shiftKey ? e.deltaY : 0;
    if (Math.abs(dx) < 8) return;
    e.preventDefault();
    if (dx > 0) ui.openWarehouse();
    else ui.showFactory();
  },
  { passive: false },
);

ui.onPan = (where) => scene.panTo(where);
scene.onFollowTrain = (where) => (where === 'factory' ? ui.showFactory() : ui.openWarehouse());
ui.onSearch = (q) => (scene.highlight = q);

window.addEventListener('resize', resize);
resize();
requestAnimationFrame(frame);
