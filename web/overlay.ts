/**
 * Flat labels over the 3D view, drawn on the 2D canvas in floor-page px (W x H): area titles, crate tags and
 * badges, machine tool signs and the hopper's hint (area titles are painted on the floor, see world3d.ts). Each is pinned to a 3D point through
 * the camera, so it follows the camera when it pans.
 */
import { NET } from './belts';
import { AREAS, type Area, HOPPER } from './layout';
import { C, crateColor, fillSquircle, minutes, RADIUS, short } from './paint';
import type { SceneView, ViewCrate } from './scene';
import { squirclePath } from './shapes';
import { Smoke } from './smoke';
import { STACKS } from './warehouse';
import { chimneyTop, MACHINE_TOP, type FloorPlate, LEVEL, WALLED, World3D } from './world3d';

const TITLES: Record<Area, string> = { intake: 'INTAKE', working: 'ASSEMBLY HALL', storage: 'STORAGE', dock: 'LOADING DOCK', freight: 'FREIGHT' };
const TAG_FONT = '700 10px system-ui, sans-serif';

/** A rounded plate with text, top-left at (x, y). Returns its width. */
function plate(ctx: CanvasRenderingContext2D, x: number, y: number, text: string, opts: { font?: string; fill?: string; ink?: string; h?: number; swatch?: string } = {}): number {
  ctx.font = opts.font ?? TAG_FONT;
  const pad = opts.swatch ? 18 : 7;
  const h = opts.h ?? 16;
  const w = Math.ceil(ctx.measureText(text).width) + pad + 7;
  fillSquircle(ctx, x, y, w, h, RADIUS.small, opts.fill ?? 'rgba(26,24,38,0.86)');
  if (opts.swatch) fillSquircle(ctx, x + 5, y + h / 2 - 4, 8, 8, 2, opts.swatch);
  ctx.fillStyle = opts.ink ?? C.text;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x + pad, y + h / 2 + 0.5);
  return w;
}

/** The overlay keeps only the smoke between frames: puffs released at the machine stacks and engines drift on screen. */
export class Overlay {
  private readonly smoke = new Smoke();
  private last = 0;
  /** Where each crate's tag was drawn last frame: tags are clickable too. */
  private tags: { id: string; x: number; y: number; w: number; h: number }[] = [];

  /** The crate whose tag is under an overlay px. */
  hit(p: { x: number; y: number }): string | null {
    for (let i = this.tags.length - 1; i >= 0; i--) {
      const t = this.tags[i];
      if (p.x >= t.x && p.x <= t.x + t.w && p.y >= t.y && p.y <= t.y + t.h) return t.id;
    }
    return null;
  }

  draw(ctx: CanvasRenderingContext2D, world: World3D, view: SceneView, t: number, opts: { hover: string | null; selected: string | null; hopper: boolean }): void {
    // Puffs live in the view's un-panned frame, so ones already in the air pan with the floor, not the window.
    const o = world.toScreen({ x: 0, y: 0 });
    const c = world.toScreen({ x: view.camX, y: 0 });
    const pan = { x: c.x - o.x, y: c.y - o.y };
    const at = (p: { x: number; y: number }) => ({ x: p.x + pan.x, y: p.y + pan.y });
    view.machines.forEach((m, i) => {
      const top = chimneyTop(m.pos);
      const stack = world.toScreen(top.at, top.height);
      this.smoke.source(`stack-${i}`, at(stack), m.mode === 'working', 'stack');
      // Blocked machines belch; one simply awaiting your reply sits quiet.
      this.smoke.source(`belch-${i}`, at(stack), m.mode === 'jammed' && !m.asked, 'belch');
    });
    this.smoke.update(this.last ? Math.min(0.1, (t - this.last) / 1000) : 0);
    this.last = t;
    this.tags = drawLabels(ctx, world, view, opts);
    ctx.save();
    ctx.translate(-pan.x, -pan.y);
    this.smoke.draw(ctx, (x, y, size) => squirclePath(ctx, x, y, size, size, size * 0.3));
    ctx.restore();
  }
}

function drawLabels(ctx: CanvasRenderingContext2D, world: World3D, view: SceneView, opts: { hover: string | null; selected: string | null; hopper: boolean }): { id: string; x: number; y: number; w: number; h: number }[] {
  const tags: { id: string; x: number; y: number; w: number; h: number }[] = [];
  ctx.save();
  floorLabels(world, view);

  // The hopper only says what it does while you point at it.
  if (opts.hopper) {
    const hopper = world.toScreen({ x: HOPPER.x + HOPPER.w / 2, y: HOPPER.y + HOPPER.h / 2 }, 2.9);
    ctx.font = TAG_FONT;
    plate(ctx, hopper.x - ctx.measureText('new session').width / 2 - 7, hopper.y - 20, 'new session', { fill: '#f5f3ff', ink: '#1c1917' });
  }

  for (const m of view.machines) {
    if (m.mode !== 'working' || !m.crate?.lastTool) continue;
    const p = world.toScreen(m.pos, MACHINE_TOP + 0.5);
    ctx.font = TAG_FONT;
    plate(ctx, p.x - ctx.measureText(m.crate.lastTool).width / 2 - 7, p.y - 18, m.crate.lastTool, { fill: '#e8e6f5', ink: '#1c1b26' });
  }

  // The crate pointed at or selected goes last: its whole tag sits on top of its neighbours' (and takes clicks).
  const last = (c: ViewCrate) => (c.id === opts.hover || c.id === opts.selected ? 1 : 0);
  for (const c of [...view.crates].sort((a, b) => last(a) - last(b))) {
    if (c.falling || c.phase === 'tube' || c.phase === 'toFreight') continue;
    // Buried in a pile, a crate shows its tag only when pointed at, selected, or found by the search.
    if (c.covered && !c.found && c.id !== opts.hover && c.id !== opts.selected) continue;
    // Shelved in the warehouse, a crate shows its tag only when pointed at, selected, or found by the search.
    if (c.phase === 'yard' && !c.held && !c.found && c.id !== opts.hover && c.id !== opts.selected) continue;
    tags.push({ id: c.id, ...tag(ctx, world, view, c, c.id === opts.hover, c.id === opts.selected) });
  }
  ctx.restore();
  return tags;
}

const TITLE = { fill: C.orange, ink: '#1c1917' };

/**
 * Each platform's title painted low on its floor, clear of what stands there (see World3D.floorLabel), with
 * the assembly hall's live jam tags (red: blocked on a prompt; yellow: asked you) and the freight station's count
 * beside theirs.
 */
function floorLabels(world: World3D, view: SceneView): void {
  const waiting = view.machines.filter((m) => m.mode === 'jammed');
  const asked = waiting.filter((m) => m.asked).length;
  const blocked = waiting.length - asked;
  const extra: Partial<Record<Area, FloorPlate[]>> = {
    working: [
      ...(blocked ? [{ text: `${blocked} jammed · blocked on you`, fill: C.alert, ink: '#fff' }] : []),
      ...(asked ? [{ text: `${asked} awaiting your reply`, fill: C.awaiting, ink: '#1c1917' }] : []),
    ],
    freight: [{ text: `${view.archivedCount} archived`, fill: 'rgba(26,24,38,0.85)', ink: C.text }],
  };
  for (const area of Object.keys(AREAS) as Area[]) world.floorLabel(area, AREAS[area], [{ text: TITLES[area], ...TITLE }, ...(extra[area] ?? [])], WALLED.includes(area) ? 'wall' : 'floor');
  world.floorLabel('warehouse', STACKS.platform, [{ text: 'WAREHOUSE', ...TITLE }], 'wall');
}

/** How wide `plate` draws a plate. */
function plateWidth(ctx: CanvasRenderingContext2D, text: string, swatch: boolean): number {
  ctx.font = TAG_FONT;
  return Math.ceil(ctx.measureText(text).width) + (swatch ? 18 : 7) + 7;
}

/**
 * Draws a crate's tag (its colour and label, with its badges: pile count, ready to ship) and returns where it is, for
 * clicking. On the move or in a pile the tag sits to the crate's right. Parked at the dock, the crate's wait shows
 * above it and its tag is centred below it (the isometric view sets neighbouring spots apart on screen).
 */
function tag(ctx: CanvasRenderingContext2D, world: World3D, view: SceneView, c: ViewCrate, hover: boolean, selected: boolean): { x: number; y: number; w: number; h: number } {
  const top = World3D.crateBase(c) + LEVEL;
  const fill = selected ? C.amber : hover ? '#f5f3ff' : undefined;
  const ink = selected || hover ? '#1c1917' : undefined;
  const badges = [...(c.under > 0 ? [{ text: `+${c.under}`, fill: '#e5e7eb', ink: '#111' }] : []), ...(c.crate.readyToShip ? [{ text: 'SHIP?', fill: C.ship, ink: '#052e22' }] : [])];
  const draw = (x0: number, y: number, text: string) => {
    let x = x0 + plate(ctx, x0, y, text, { swatch: crateColor(c.crate.id), fill, ink }) + 3;
    for (const b of badges) x += plate(ctx, x, y, b.text, b) + 3;
    return { x: x0, y, w: x - 3 - x0, h: 16 };
  };
  const parked = !c.moving && !c.held && c.phase === 'floor' && c.crate.zone === 'dock';
  const slots = NET.dock.slots;
  const spot = parked ? slots.findIndex((s) => Math.abs(s.pos.x - c.x) < 2 && Math.abs(s.pos.y - c.y) < 2) : -1;
  if (spot < 0) {
    const p = world.toScreen({ x: c.x, y: c.y }, top);
    const right = world.toScreen({ x: c.x + 18, y: c.y }, top);
    return draw(right.x + 2, p.y - 8, short(c.crate.label, c.moving && !hover && !selected ? 12 : 22));
  }
  const head = world.toScreen({ x: c.x, y: c.y }, top);
  const wait = minutes(view.now - c.crate.zoneSince);
  plate(ctx, head.x - plateWidth(ctx, wait, false) / 2, head.y - 24, wait, { fill: 'rgba(26,24,38,0.7)', ink: C.dim });
  const foot = world.toScreen({ x: c.x, y: c.y }, World3D.crateBase(c));
  const text = short(c.crate.label, 22);
  const w = plateWidth(ctx, text, true) + badges.reduce((sum, b) => sum + plateWidth(ctx, b.text, false) + 3, 0);
  return draw(foot.x - w / 2, foot.y + 10, text);
}
