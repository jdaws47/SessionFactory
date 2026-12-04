/**
 * The palette and small canvas helpers shared by the overlay and the UI, plus naming for belt sections and machine
 * modes. The floor itself is drawn in 3D (world3d.ts).
 */
import { AWAITING_REPLY, type CrateView } from '../src/shared/types';
import { ALL_TRACKS, type Track } from './belts';
import { squirclePath } from './shapes';

export const C = {
  floorTop: '#1d1915',
  floorBottom: '#120f0d',
  concrete: '#2b2d31',
  concreteSeam: '#25272b',
  concreteEdge: '#3d4047',
  orange: '#f28c28',
  orangeDark: '#b45f13',
  amber: '#f6b545',
  text: '#ece4d8',
  dim: '#9b9286',
  rail: '#4a4e55',
  railLight: '#5f646c',
  beltSurface: '#141517',
  section: '#34363c',
  machineTop: '#565c66',
  machineBottom: '#30343a',
  alert: '#ef4444',
  awaiting: '#facc15',
  ship: '#34d399',
  plant: '#2f7466',
  plantTip: '#62d1b2',
  rock: '#2c2723',
};

/** Squircle radii: crates stay soft; everything else is only gently rounded. */
export const RADIUS = { crate: 14, small: 4, medium: 7, large: 12 };
/** Stable colour per crate (sessions roam across repos, so the directory is no use for this). */
export function crateColor(id: string, light = 52): string {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h}, 50%, ${light}%)`;
}

export function minutes(ms: number): string {
  const m = Math.floor(ms / 60000);
  if (m < 1) return '<1m';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h${m % 60 ? `${m % 60}m` : ''}` : `${Math.floor(h / 24)}d`;
}

export function short(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function fillSquircle(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, fill: string | CanvasGradient): void {
  squirclePath(ctx, x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
}

export const trackIds = new Map<Track, number>(ALL_TRACKS.map((t, i) => [t, i]));

export function sectionKey(track: Track, section: number): string {
  return `${trackIds.get(track)}:${section}`;
}

export type MachineMode = 'idle' | 'working' | 'jammed';

export function modeOf(crate: CrateView | undefined): MachineMode {
  if (!crate) return 'idle';
  return crate.zone === 'alert' ? 'jammed' : 'working';
}

/** Waiting on your reply in plain text rather than blocked on a prompt. */
export function awaitingReply(crate: CrateView | undefined): boolean {
  return !!crate && crate.zone === 'alert' && AWAITING_REPLY.includes(crate.alertReason ?? '');
}
