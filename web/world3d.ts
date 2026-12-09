/**
 * The factory in 3D: Kenney Factory Kit models under an orthographic three-quarter camera. The simulation stays 2D
 * (scene.ts); a floor point (x, y) in px is world (x / S, height, y / S). Everything static is built once; crates,
 * cranes, belt decks and machine lights follow the scene's view every frame.
 */
import * as THREE from 'three';
import { ALL_TRACKS, CORNER_R, FREIGHT, HOPPER_DROP, JUNCTIONS, LOOP, LOOP_R, NET, type Pose, Track, YARD } from './belts';
import { type Area, AREAS, H, HOPPER, OPERATOR, type Point, type Rect, W } from './layout';
import { C, fillSquircle, RADIUS } from './paint';
import { laid, shownRange } from './laid';
import { meshOf, model, type SpaceName, spaceModel } from './models';
import { HOPPER_FALL, type SceneView, type ViewCrate } from './scene';
import { SPOTS, STACKS, WAREHOUSE_X, WORLD_W } from './warehouse';
import { Tube, TUBE as TUBE_LINE, type TubeEnd } from './tube';

/** Floor px per world unit: one conveyor piece is one unit wide, as a belt is 30px. */
export const S = 30;
/** Belts are the kit's conveyors flattened a little; crates ride on top. */
const BELT_SQUASH = 0.6;
/** Belts run this far above the floor, world units, on posts (see SUPPORT). */
const BELT_LIFT = 0.15;
export const BELT_TOP = BELT_LIFT + 0.4 * BELT_SQUASH;
/** box-large is 0.55 tall (before CRATE_SCALE): one pile level. */
export const LEVEL = 0.55 * 0.85;
/** Height a crane carries a crate at, fully lifted (above any pile it passes over, and the tube's mouths). */
const CARRY = 2.7;
/**
 * The warehouse crane is the kit's jib crane at TRACK_CRANE scale on tracks along the back and front of the
 * warehouse, its arm stretched across the whole field to a second support.
 */
const TRACK_CRANE = 1.5;
/** Where the kit crane's arm reaches its full width, before the chamfer on its tip (its own units). */
const ARM_END = 2.94;
/**
 * Jib cranes for the storage yard and the freight station: each post stands clear of crate spots and belts, and
 * the arm (3 units long at scale 1) reaches every spot its crane serves.
 */
const JIB = {
  storage: { post: YARD.post, scale: 1.6 },
  freight: { post: FREIGHT.post, scale: 1.6 },
};
const ELEVATION = THREE.MathUtils.degToRad(40);
const YAW = THREE.MathUtils.degToRad(-28);
/** Zoom out past the floor's corners by this much, so the edge platforms keep a margin. */
const FIT = 1.02;

/** One plate in a floor label. */
export interface FloorPlate {
  text: string;
  fill: string;
  ink: string;
}

export const KIT = {
  /** The planet: rust-brown dust round the factory. */
  ground: '#2a1a17',
  /** The sides of a platform's slab, a shade darker than its floor tiles. */
  slab: '#4b4c7c',
  groundDark: '#2a2840',
  purple: '#5d5f9a',
  lavender: '#9ea3d6',
  dark: '#2c2b3f',
  orange: '#f2a03d',
  orangeDark: '#c9741f',
  red: '#e5484d',
  amber: '#f5c542',
};

const X = (x: number) => x / S;
const Z = (y: number) => y / S;

function mat(color: string, extra: THREE.MeshStandardMaterialParameters = {}): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness: 0.85, metalness: 0.05, ...extra });
}

function box(w: number, h: number, d: number, material: THREE.Material): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/** A kit structure piece's geometry without the floor tile it is modelled standing on. */
function withoutFloor(geometry: THREE.BufferGeometry): THREE.BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  const pos = g.getAttribute('position');
  const keep: number[] = [];
  for (let i = 0; i < pos.count; i += 3) if (![i, i + 1, i + 2].every((v) => Math.abs(pos.getY(v)) < 0.001)) keep.push(i, i + 1, i + 2);
  return subset(g, keep);
}

/** A non-indexed geometry with only the given vertices (whole triangles), every attribute kept. */
function subset(src: THREE.BufferGeometry, keep: number[]): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  for (const [name, attr] of Object.entries(src.attributes)) {
    const a = attr as THREE.BufferAttribute;
    const out = new (a.array.constructor as Float32ArrayConstructor)(keep.length * a.itemSize);
    keep.forEach((v, n) => {
      for (let c = 0; c < a.itemSize; c++) out[n * a.itemSize + c] = a.array[v * a.itemSize + c];
    });
    g.setAttribute(name, new THREE.BufferAttribute(out, a.itemSize, a.normalized));
  }
  return g;
}

/**
 * A junction housing's geometry with doorways in its side walls (local z sign): whole faces of the wall between its
 * posts are left out, and the corners of its orange plinth on that side, so nothing is cut partway (the tunnel's
 * insides and the posts stay whole). The wall's edge faces beside each post, which also close the post's inner side,
 * are trimmed back to the post.
 */
function withDoorways(geometry: THREE.BufferGeometry, sides: number[]): THREE.BufferGeometry {
  const src = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  const pos = src.getAttribute('position');
  const keep: number[] = [];
  for (let i = 0; i < pos.count; i += 3) {
    const t = [i, i + 1, i + 2];
    const mid = (get: (v: number) => number) => t.reduce((sum, v) => sum + get(v), 0) / 3;
    const [x, y, z] = [mid((v) => pos.getX(v)), mid((v) => pos.getY(v)), mid((v) => pos.getZ(v))];
    const side = sides.find((sd) => z * sd >= DOOR.wall);
    if (side === undefined) {
      keep.push(...t);
      continue;
    }
    if ((Math.abs(x) < DOOR.half && y < DOOR.top) || Math.max(...t.map((v) => pos.getY(v))) <= DOOR.plinth) continue;
    if (t.every((v) => Math.abs(Math.abs(pos.getX(v)) - DOOR.jamb) < 0.01)) for (const v of t) if (pos.getZ(v) * side > DOOR.post) pos.setZ(v, side * DOOR.post);
    keep.push(...t);
  }
  return subset(src, keep);
}

const drawnPaths = new Map<Track, Track>();
/**
 * The path a belt is drawn along: its track with true circular corners of the same radius. The track's own corners
 * are squircles, tight in the middle, where a belt as wide as ours would pinch to a point on the inside. A branch's
 * turn at its junction is square: it is inside the housing, and the belt shown leaves the housing's wall straight.
 */
function drawnPath(track: Track): Track {
  let out = drawnPaths.get(track);
  if (out) return out;
  const orth = track.closed ? track.bends : [track.pts[0], ...track.bends, track.pts[track.pts.length - 1]];
  const r = track === LOOP ? LOOP_R : CORNER_R;
  const n = orth.length;
  const pts: Point[] = [];
  const unit = (a: Point, b: Point) => {
    const d = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (b.x - a.x) / d, y: (b.y - a.y) / d };
  };
  for (let i = 0; i < n; i++) {
    const v = orth[i];
    if (!track.closed && (i === 0 || i === n - 1)) {
      pts.push(v);
      continue;
    }
    if (JUNCTIONS.some((j) => Math.hypot(j.at.x - v.x, j.at.y - v.y) < 2)) {
      pts.push(v);
      continue;
    }
    const d1 = unit(orth[(i - 1 + n) % n], v);
    const d2 = unit(v, orth[(i + 1) % n]);
    const c = { x: v.x - d1.x * r + d2.x * r, y: v.y - d1.y * r + d2.y * r };
    for (let k = 0; k <= ARC_STEPS; k++) {
      const th = (k / ARC_STEPS) * (Math.PI / 2);
      pts.push({ x: c.x - d2.x * r * Math.cos(th) + d1.x * r * Math.sin(th), y: c.y - d2.y * r * Math.cos(th) + d1.y * r * Math.sin(th) });
    }
  }
  out = new Track(pts, track.closed, track.bends);
  drawnPaths.set(track, out);
  return out;
}
/** Segments in a drawn belt's quarter-circle corner. */
const ARC_STEPS = 16;

/** A cross-section: closed outline of [across, up] points, world units. */
type Profile = [number, number][];

/** Points along a track from s0 to s1 (floor px), with their distance along it; closed when it is the whole of a closed track. */
function pathOf(track: Track, s0: number, s1: number): { pts: { x: number; y: number; s: number }[]; closed: boolean } {
  const closed = track.closed && s0 <= 0 && s1 >= track.total;
  const start = track.at(s0);
  const pts = [{ x: start.x, y: start.y, s: s0 }];
  for (let i = 0; i < track.pts.length; i++) {
    const s = track.len[i];
    if (s > s0 + 0.01 && s < s1 - 0.01) pts.push({ x: track.pts[i].x, y: track.pts[i].y, s });
  }
  const end = track.at(s1);
  if (!closed) pts.push({ x: end.x, y: end.y, s: s1 });
  return { pts, closed };
}

/** Across-directions (unit, floor px) at each point of a path, mitred where it turns. */
function acrossOf(pts: Point[], closed: boolean): Point[] {
  const n = pts.length;
  const dir = (i: number, j: number) => {
    const d = Math.hypot(pts[j].x - pts[i].x, pts[j].y - pts[i].y) || 1;
    return { x: (pts[j].x - pts[i].x) / d, y: (pts[j].y - pts[i].y) / d };
  };
  return pts.map((_, i) => {
    const prev = i > 0 ? dir(i - 1, i) : closed ? dir(n - 1, 0) : dir(0, 1);
    const next = i < n - 1 ? dir(i, i + 1) : closed ? dir(n - 1, 0) : dir(n - 2, n - 1);
    const t = { x: prev.x + next.x, y: prev.y + next.y };
    const tl = Math.hypot(t.x, t.y) || 1;
    const a = { x: -t.y / tl, y: t.x / tl };
    const miter = Math.min(2, 1 / Math.max(0.5, a.x * -prev.y + a.y * prev.x));
    return { x: a.x * miter, y: a.y * miter };
  });
}

/** Cross-sections swept along a track from s0 to s1, capped at open ends: flat-shaded, either side lit. */
function sweep(track: Track, s0: number, s1: number, profiles: Profile[]): THREE.BufferGeometry {
  const { pts, closed } = pathOf(track, s0, s1);
  const across = acrossOf(pts, closed);
  const at = (i: number, [l, y]: [number, number]) => [X(pts[i].x) + across[i].x * l, y, Z(pts[i].y) + across[i].y * l];
  const out: number[] = [];
  const segs = closed ? pts.length : pts.length - 1;
  for (const profile of profiles) {
    for (let e = 0; e < profile.length; e++) {
      const a = profile[e];
      const b = profile[(e + 1) % profile.length];
      for (let i = 0; i < segs; i++) {
        const j = (i + 1) % pts.length;
        out.push(...at(i, a), ...at(j, a), ...at(j, b), ...at(i, a), ...at(j, b), ...at(i, b));
      }
    }
    if (closed) continue;
    for (const i of [0, pts.length - 1]) for (let k = 1; k < profile.length - 1; k++) out.push(...at(i, profile[0]), ...at(i, profile[k]), ...at(i, profile[k + 1]));
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(out, 3));
  g.computeVertexNormals();
  return g;
}

/** A belt's deck from s0 to s1: a strip between the rails, its texture running along it from `vFrom` px. */
function deckGeometry(track: Track, s0: number, s1: number, vFrom: number): THREE.BufferGeometry {
  const { pts, closed } = pathOf(track, s0, s1);
  const across = acrossOf(pts, closed);
  const pos: number[] = [];
  const uv: number[] = [];
  const n = closed ? pts.length + 1 : pts.length;
  for (let k = 0; k < n; k++) {
    const i = k % pts.length;
    const s = k === pts.length ? s1 : pts[i].s;
    for (const side of [-1, 1]) {
      pos.push(X(pts[i].x) + across[i].x * side * DECK.half, BELT_TOP, Z(pts[i].y) + across[i].y * side * DECK.half);
      uv.push((side + 1) / 2, (s + vFrom) / DECK.length);
    }
  }
  const index: number[] = [];
  for (let k = 0; k < n - 1; k++) index.push(k * 2, k * 2 + 2, k * 2 + 1, k * 2 + 1, k * 2 + 2, k * 2 + 3);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/**
 * The deck running round the roller at a belt's end, from the deck down to the belt's underside: a half-cylinder
 * past the end at drawn distance `s`, going on (`way` 1) or back (-1), textured on from the deck so its seams roll
 * over the edge with it.
 */
function endWrap(p: Pose, s: number, way: number, vFrom: number): THREE.BufferGeometry {
  const d = { x: Math.cos(p.angle) * way, z: Math.sin(p.angle) * way };
  const across = { x: -Math.sin(p.angle), z: Math.cos(p.angle) };
  const steps = 10;
  const pos: number[] = [];
  const uv: number[] = [];
  for (let k = 0; k <= steps; k++) {
    const th = (k / steps) * Math.PI;
    const out = Math.sin(th) * ROLLER_R;
    const y = BELT_TOP - ROLLER_R + Math.cos(th) * ROLLER_R;
    const v = (s + way * th * ROLLER_R * S + vFrom) / DECK.length;
    for (const side of [-1, 1]) {
      pos.push(X(p.x) + d.x * out + across.x * side * DECK.half, y, Z(p.y) + d.z * out + across.z * side * DECK.half);
      uv.push((side + 1) / 2, v);
    }
  }
  const index: number[] = [];
  for (let k = 0; k < steps; k++) index.push(k * 2, k * 2 + 2, k * 2 + 1, k * 2 + 1, k * 2 + 2, k * 2 + 3);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

/** A turntable's round deck: the belt's deck, ribbed across, between two guide stripes; it shows which way it faces. */
function turntableTexture(): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d')!;
  g.fillStyle = DECK_LOOK.base;
  g.fillRect(0, 0, size, size);
  g.fillStyle = DECK_LOOK.rib;
  // A cylinder's cap maps u across the plate (local z) and v along it (local x): ribs run along u, stripes along v.
  for (let y = 4; y < size; y += 16) g.fillRect(0, y, size, DECK_LOOK.ribWidth);
  g.fillStyle = BELT.color;
  for (const x of [10, size - 16]) g.fillRect(x, 0, 6, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/**
 * The rubber deck: the kit's belt colour with a faint rib across it every tile and a sprinkling of dust, so a
 * running belt shows it is moving. One DECK.length of belt, repeating.
 */
function deckTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 32;
  c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = DECK_LOOK.base;
  g.fillRect(0, 0, c.width, c.height);
  const ribs = DECK.length / S;
  g.fillStyle = DECK_LOOK.rib;
  for (let k = 0; k < ribs; k++) g.fillRect(0, (k * c.height) / ribs, c.width, DECK_LOOK.ribWidth);
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
  for (let k = 0; k < DECK_LOOK.specks; k++) {
    g.fillStyle = rnd() < 0.5 ? DECK_LOOK.dust : DECK_LOOK.grit;
    g.fillRect(Math.floor(rnd() * c.width), Math.floor(rnd() * c.height), 1, 1);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 4;
  return t;
}

/**
 * A crate's facing: its yaw; riding a belt, the belt's heading last seen and how the crate sits on it in quarter
 * turns; and how far off square it sits (`skew`: easing from one corner's wobble to the next over a turn).
 */
interface CrateYaw {
  yaw: number;
  heading?: number;
  quarter?: number;
  skew: { from: number; to: number; turned: number; corners: number };
}

/** How far off square a crate sits partway round a turn (radians). */
function skewOf(k: CrateYaw['skew']): number {
  return k.from + (k.to - k.from) * Math.min(1, k.turned / (Math.PI / 2));
}

/** Where a crate settles off square after its nth corner: up to WOBBLE either way, the same every load. */
function wobble(id: string, n: number): number {
  let h = n * 2654435761;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (((h >>> 0) % 10000) / 10000 - 0.5) * 2 * WOBBLE;
}

/** A crate settles up to this far off square on a belt after a corner (radians: 2°). */
const WOBBLE = (2 * Math.PI) / 180;
/** Radius the deck turns round at a belt's end (world units): half the belt's depth, so it wraps from the deck to its underside. */
const ROLLER_R = (BELT_TOP - BELT_LIFT) / 2;

/**
 * The way a crate on a belt faces: the belt's heading, except on a junction's turntable, where it keeps straight on
 * and swings round fast in the middle (the belt's turn there squeezed into the middle TURNTABLE.snap of it).
 */
function facing(c: SceneView['crates'][number]): number | undefined {
  if (c.heading === undefined || !JUNCTIONS.some((j) => Math.hypot(c.x - j.at.x, c.y - j.at.y) < TURNTABLE.radius * S)) return c.heading;
  const quarter = Math.PI / 2;
  const base = Math.floor(c.heading / quarter) * quarter;
  const f = (c.heading - base) / quarter;
  const g = Math.min(1, Math.max(0, (f - 0.5) / TURNTABLE.snap + 0.5));
  return base + quarter * g * g * (3 - 2 * g);
}

/**
 * The operator: how far right of the operator's spot the chair stands (px), skin colour, arm segment length; the
 * arm's pose typing, reaching for the mug and drinking (radians: shoulder forward-and-up `sz` and out `sx`, elbow
 * `ez`); the keyboard's distance out under the hands (world units), typing speed (radians/s), and how often and how
 * long a sip is (s).
 */
/** A pose of the operator's arm: see PERSON. */
interface Pose3 {
  sz: number;
  sx: number;
  ez: number;
}
/** The operator's desk top's height, and the mug's height (world units). */
const DESK_TOP = 0.65;
const MUG = { h: 0.14 };
const PERSON = {
  at: 24,
  skin: '#e9b98f',
  arm: 0.24,
  type: { sz: 0.45, sx: 0, ez: 1.12 },
  reach: { sz: 0.5, sx: -0.55, ez: 0.95 },
  drink: { sz: 0.35, sx: -0.35, ez: 2.45 },
  keys: 0.42,
  tapRate: 18,
  sipEvery: 14,
  sip: 3.2,
};

/**
 * Junction turntables: radius (world units, inside the housing's walls), the drum's colour, and how much of a crate's
 * crossing its turn is squeezed into (see facing).
 */
const TURNTABLE = { radius: 0.45, drum: '#4a4a6e', snap: 0.3 };
/** A belt turns at most this much (radians) at a vertex of its path: a bigger jump is a crate changing belts. */
const MAX_BELT_TURN = 0.5;
/** The deck's look: base colour, the rib across it each tile (canvas px thick), and specks of dust and grit. */
const DECK_LOOK = { base: '#9a9ac0', rib: '#8686b0', ribWidth: 2, specks: 90, dust: 'rgba(225,225,245,0.35)', grit: 'rgba(60,60,90,0.3)' };

/** A key picked at random by weight, u in [0, 1). */
function pick<K extends string>(weights: Record<K, number>, u: number): K {
  const entries = Object.entries(weights) as [K, number][];
  let left = u * entries.reduce((n, [, w]) => n + w, 0);
  for (const [k, w] of entries) if ((left -= w) < 0) return k;
  return entries[entries.length - 1][0];
}

/** Places a model with its base centred on floor point p, turned by quarter turns clockwise (seen from above). */
function put(o: THREE.Object3D, p: Point, y = 0, turn = 0): THREE.Object3D {
  o.position.set(X(p.x), y, Z(p.y));
  o.rotation.y = -turn * (Math.PI / 2);
  return o;
}

/** A crane as drawn: the kit's chain-and-magnet lift hanging from a jib's arm. */
interface CraneRig {
  /** Height the lift hangs from. */
  top: number;
  lift: THREE.Object3D;
  chain: THREE.Object3D;
  magnet: THREE.Object3D;
  /** A jib crane: its post, and the arm that swings to point at the lift. */
  post?: Point;
  arm?: THREE.Object3D;
  /** A crane on a track: the carriage that runs along it with the lift. */
  carriage?: THREE.Object3D;
}

interface Machine {
  body: THREE.Object3D;
  /** The body and everything on its roof: they light up together and are clicked as one. */
  parts: THREE.Object3D[];
  /** The beacons' lenses, lit by the machine's state. */
  lamps: THREE.Mesh[];
  /** The press hanging inside: the parts of the kit's piston that slide (its rod and the plate on it). */
  press: THREE.Object3D[];
  /** Two meshing gears on the side wall: the second turns the other way, half a tooth on. */
  cogs: [THREE.Object3D, THREE.Object3D];
}

export class World3D {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera: THREE.OrthographicCamera;
  private readonly scene = new THREE.Scene();
  private readonly crates = new Map<string, THREE.Object3D>();
  /**
   * Which way each crate faces (radians about the vertical); and riding a belt, the belt's heading last seen and how
   * the crate sits on it, in quarter turns.
   */
  private readonly yaws = new Map<string, CrateYaw>();
  private readonly crateMeshes = new Map<THREE.Object3D, string>();
  private machines: Machine[] = [];
  private cranes: Record<'storage' | 'freight' | 'gantry', CraneRig>;
  /** Every belt's deck, a piece per section: its own copy of the deck texture, scrolled as far as the section has run. */
  private readonly decks: { map: THREE.Texture; travelled: (view: SceneView) => number }[] = [];
  private readonly deckTexture = deckTexture();
  private readonly turntableTexture = turntableTexture();
  /** The operator's moving parts. */
  private person?: {
    body: THREE.Object3D;
    head: THREE.Object3D;
    arms: { shoulder: THREE.Object3D; elbow: THREE.Object3D; hand: THREE.Object3D }[];
    mug: THREE.Object3D;
    /** Mug centre from the right hand while held, and where it stands on the desk (set on the first update). */
    grip?: THREE.Vector3;
    rest?: THREE.Vector3;
  };
  /** Each junction's turntable deck, and where it stands. */
  private readonly turntables: { plate: THREE.Object3D; at: Point }[] = [];
  private readonly beltMat = mat(BELT.color, { flatShading: true });
  private readonly raycaster = new THREE.Raycaster();
  private readonly decals = new Map<string, { key: string; mesh: THREE.Mesh }>();
  private lastView?: SceneView;
  /** Floor footprints (px) of everything standing on the floor, which floor labels keep clear of. */
  private readonly obstacles: Rect[] = [];
  /** Everything that stands up from the floor and can hide a floor label from the camera. */
  private occluders: THREE.Object3D[] = [];
  private floorTiles?: THREE.Object3D;
  /** The platforms' floors, px: a junction standing off them gets legs down to the ground. */
  private floorRects: Rect[] = [];
  /** Posts under the belts and junctions, built as one instanced mesh. */
  private readonly posts: THREE.Matrix4[] = [];
  private groundMesh?: THREE.Object3D;
  /**
   * Machine lamps: grey when off, pale lavender while working; when the machine needs you, the colour of the
   * assembly hall's badge for it: red blinking when jammed, yellow when it only awaits your reply.
   */
  private readonly lamps = {
    off: mat('#8a8a96'),
    working: mat('#c4bfff', { emissive: '#b3adf5', emissiveIntensity: 0.6 }),
    jammed: mat(C.alert, { emissive: C.alert, emissiveIntensity: 1.2 }),
    asked: mat(C.awaiting, { emissive: C.awaiting, emissiveIntensity: 1.2 }),
  };

  constructor(canvas: HTMLCanvasElement | OffscreenCanvas, opts: { preserveDrawingBuffer?: boolean } = {}) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: !!opts.preserveDrawingBuffer });
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene.background = new THREE.Color(KIT.ground);
    this.camera = new THREE.OrthographicCamera(-W / S / 2, W / S / 2, H / S / 2, -H / S / 2, -200, 400);
    this.camera.layers.enable(GLASS_LAYER);
    this.lights();
    this.ground();
    const walled = this.backWalls([...WALLED.map((a) => AREAS[a]), STACKS.platform]);
    this.platforms([...Object.values(AREAS), STACKS.platform].map((r) => walled.get(r) ?? r));
    this.belts();
    this.machinesBuild();
    this.hopper();
    this.operator();
    this.tube();
    this.wilds();
    this.cranes = {
      storage: this.jib(JIB.storage.post, JIB.storage.scale),
      freight: this.jib(JIB.freight.post, JIB.freight.scale),
      gantry: this.trackCrane(STACKS.track),
    };
    this.collectObstacles();
    this.occluders = this.scene.children.filter((o) => o !== this.floorTiles && o !== this.groundMesh && !(o instanceof THREE.Light));
  }

  setSize(width: number, height: number, pixelRatio: number): void {
    this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
  }

  private lights(): void {
    this.scene.add(new THREE.HemisphereLight('#e6e8ff', '#4a4466', 2.2));
    // Shadow maps only know blocked or not, so the sun is two lights from one place: most of it is blocked by solid
    // things only, and the rest by the glass tube too. Under the glass the sun is a little dimmer; under anything solid
    // it is gone.
    this.sun(2.8 * (1 - TUBE_SHADOW), [4096, 2048], false);
    this.sun(2.8 * TUBE_SHADOW, [2048, 1024], true);
  }

  private sun(intensity: number, map: [number, number], glass: boolean): void {
    const sun = new THREE.DirectionalLight('#fff1dc', intensity);
    // From the upper left and a little behind, well off the camera's line of sight, so shadows fall to the right where
    // you can see them.
    sun.position.set(WORLD_W / S / 2 - 40, 60, H / S / 2 - 15);
    sun.target.position.set(WORLD_W / S / 2, 0, H / S / 2);
    sun.castShadow = true;
    sun.shadow.mapSize.set(...map);
    // A shadow camera on layer 0 alone falls back to the main camera's layers (glass included), so each sun names its
    // own: layer 0 plus a layer of its own that nothing is on, and the glass's for the faint one.
    sun.shadow.camera.layers.enable(glass ? GLASS_LAYER : SOLID_SHADOW_LAYER);
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.04;
    // The shadow box is fitted round the whole world (both screens, and as high as anything stands) as the sun sees it.
    const cam = sun.shadow.camera;
    cam.position.copy(sun.position);
    cam.lookAt(sun.target.position);
    cam.updateMatrixWorld();
    const box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity, z0: Infinity, z1: -Infinity };
    for (const x of [-1, WORLD_W / S + 1]) {
      for (const z of [-1, H / S + 1]) {
        for (const y of [0, SHADOW_TOP]) {
          const v = new THREE.Vector3(x, y, z).applyMatrix4(cam.matrixWorldInverse);
          Object.assign(box, { x0: Math.min(box.x0, v.x), x1: Math.max(box.x1, v.x), y0: Math.min(box.y0, v.y), y1: Math.max(box.y1, v.y), z0: Math.min(box.z0, v.z), z1: Math.max(box.z1, v.z) });
        }
      }
    }
    Object.assign(cam, { left: box.x0, right: box.x1, bottom: box.y0, top: box.y1, near: Math.max(0.1, -box.z1 - 1), far: -box.z0 + 1 });
    cam.updateProjectionMatrix();
    this.scene.add(sun, sun.target);
  }

  private ground(): void {
    const g = new THREE.Mesh(new THREE.PlaneGeometry((WORLD_W + WILDS.beyond * 3) / S, (H + WILDS.beyond * 3) / S), mat(KIT.ground));
    g.rotation.x = -Math.PI / 2;
    g.position.set(WORLD_W / S / 2, -SLAB - 0.02, H / S / 2);
    g.receiveShadow = true;
    this.groundMesh = g;
    this.scene.add(g);
  }

  /**
   * Platforms are solid slabs SLAB deep, standing on the ground, topped with the kit's floor tiles (stretched a little
   * so a whole number of them fills each one).
   */
  private platforms(rects: Rect[]): void {
    const floor = meshOf('floor');
    const tiles: THREE.Matrix4[] = [];
    const shades: number[] = [];
    const q = new THREE.Quaternion();
    for (const r of rects) {
      const nx = Math.max(1, Math.round(X(r.w)));
      const nz = Math.max(1, Math.round(Z(r.h)));
      const tw = X(r.w) / nx;
      const td = Z(r.h) / nz;
      for (let i = 0; i < nx; i++) for (let k = 0; k < nz; k++) {
        tiles.push(new THREE.Matrix4().compose(new THREE.Vector3(X(r.x) + tw * (i + 0.5), 0.004, Z(r.y) + td * (k + 0.5)), q, new THREE.Vector3(tw, 1, td)));
        shades.push((Math.floor(i / PLATE) + Math.floor(k / PLATE)) % 2 ? PLATE_SHADE : 1);
      }
    }
    this.floorRects = rects;
    const mesh = new THREE.InstancedMesh(floor.geometry, floor.material, tiles.length);
    tiles.forEach((t, i) => {
      mesh.setMatrixAt(i, t);
      mesh.setColorAt(i, new THREE.Color(shades[i], shades[i], shades[i]));
    });
    mesh.receiveShadow = true;
    const slabs = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat(KIT.slab), rects.length);
    rects.forEach((r, i) => slabs.setMatrixAt(i, new THREE.Matrix4().compose(new THREE.Vector3(X(r.x + r.w / 2), -SLAB / 2, Z(r.y + r.h / 2)), q, new THREE.Vector3(X(r.w), SLAB, Z(r.h)))));
    slabs.castShadow = true;
    slabs.receiveShadow = true;
    const group = new THREE.Group().add(mesh, slabs);
    this.floorTiles = group;
    this.scene.add(group);
  }

  /**
   * A wall of the kit's wall pieces along the far edge of each back platform, with a corner at each end: it hides
   * nothing, and carries its title. Returns each platform grown to take in its wall, so the floor runs under it.
   */
  private backWalls(rects: Rect[]): Map<Rect, Rect> {
    const grown = new Map<Rect, Rect>();
    for (const r of rects) {
      // The kit's corner post at the left end, turned to show you its side (the right end's side faces away), then
      // the wall pieces, turned round to face the platform.
      const corner = put(model('structure-corner-outer'), { x: r.x - S / 2, y: r.y + WALL.origin * S }, 0, 3);
      corner.scale.y = WALL.height;
      const run = r.w - S;
      const n = Math.max(1, Math.round(X(run)));
      const pieces = [corner];
      for (let i = 0; i < n; i++) {
        const piece = put(model('structure-wall'), { x: r.x + S + (run / n) * (i + 0.5), y: r.y + WALL.origin * S }, 0, 2);
        piece.scale.set(run / n / S, WALL.height, 1);
        pieces.push(piece);
      }
      const box = new THREE.Box3();
      for (const piece of pieces) {
        // Without the floor tiles they come with: the platform is the floor.
        piece.traverse((m) => {
          if (m instanceof THREE.Mesh) m.geometry = withoutFloor(m.geometry);
        });
        this.scene.add(piece);
        box.expandByObject(piece);
      }
      const x = Math.min(r.x, box.min.x * S);
      const y = Math.min(r.y, box.min.z * S);
      grown.set(r, { x, y, w: Math.max(r.x + r.w, box.max.x * S) - x, h: Math.max(r.y + r.h, box.max.z * S) - y });
    }
    return grown;
  }

  /**
   * Every belt, built along its own rounded path so its corners match its straights: a frame, a rail along each side
   * and a rubber deck that scrolls with its section (see updateBelts), on posts; and a hut at each junction.
   */
  private belts(): void {
    for (const track of ALL_TRACKS) {
      const [s0, s1] = shownRange(track);
      this.belt(track, s0, s1, (s) => track.sectionOf(s), (v, section) => v.travelled(track, section), 0);
      // Posts every SUPPORT.every tiles along each straight run, clear of corners and junctions; one at least on a
      // stretch with no floor under it.
      for (const r of laid(track).runs) {
        const b = { x: r.a.x + r.ux * r.len, y: r.a.y + r.uy * r.len };
        const isCorner = (p: Point) => laid(track).corners.some((c) => Math.hypot(c.p.x - p.x, c.p.y - p.y) < 1);
        let stretches: [number, number][] = [[isCorner(r.a) ? S / 2 : 0, r.len - (isCorner(b) ? S / 2 : 0)]];
        for (const j of JUNCTIONS) {
          const d = (j.at.x - r.a.x) * r.ux + (j.at.y - r.a.y) * r.uy;
          if (Math.abs((j.at.x - r.a.x) * r.uy - (j.at.y - r.a.y) * r.ux) > 2 || d < -S / 2 || d > r.len + S / 2) continue;
          stretches = stretches.flatMap(([u, v]): [number, number][] => [[u, Math.min(v, d - S / 2)], [Math.max(u, d + S / 2), v]]).filter(([u, v]) => v - u > 0.5);
        }
        const across = { x: -r.uy, y: r.ux };
        for (const [a, z] of stretches) {
          const n = Math.max(1, Math.round((z - a) / S));
          const each = (z - a) / n;
          for (let k = 1; k < n; k++) {
            const p = { x: r.a.x + r.ux * (a + each * k), y: r.a.y + r.uy * (a + each * k) };
            if (k % SUPPORT.every === Math.floor(Math.min(n - 1, SUPPORT.every) / 2) || (n < SUPPORT.every && k === Math.floor(n / 2) && !this.onFloor(p))) {
              for (const side of [-1, 1]) this.post({ x: p.x + across.x * side * SUPPORT.spread * S, y: p.y + across.y * side * SUPPORT.spread * S }, BELT_LIFT);
            }
          }
        }
      }
    }
    for (const j of JUNCTIONS) this.junction(j);
    const posts = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), mat(KIT.purple), this.posts.length);
    this.posts.forEach((t, i) => posts.setMatrixAt(i, t));
    posts.castShadow = true;
    posts.receiveShadow = true;
    this.scene.add(posts);
  }

  /**
   * One belt from s0 to s1 along a track: its frame and rails swept along the track's path, and its deck in one piece
   * per section, each scrolling as far as its section has run (`travelled`). `vFrom` lines the deck's pattern up
   * with the belt it feeds.
   */
  private belt(track: Track, s0: number, s1: number, sectionOf: (s: number) => number, travelled: (v: SceneView, section: number) => number, vFrom: number): void {
    // Drawn along round corners (crates take squircle ones, a few px inside: see drawnPath), distances mapped across.
    const drawn = drawnPath(track);
    // (The end of a closed track is its start again: there, the drawn path's end, not its start.)
    const on = (s: number) => (track.closed && s >= track.total ? drawn.total : drawn.project(track.at(s)));
    // A belt ends at the wall of each junction housing it runs through (its sections meet in there).
    const gaps = JUNCTIONS.filter((j) => j.main === track).map((j) => track.project(j.at));
    const half = DOOR.wall * HUT * S;
    let pieces: [number, number][] = [[s0, s1]];
    for (const g of gaps) pieces = pieces.flatMap(([a, b]): [number, number][] => [[a, Math.min(b, g - half)], [Math.max(a, g + half), b]]).filter(([a, b]) => b - a > 1);
    const roll = ROLLER_R * S;
    for (const [a, b] of pieces) {
      // At each end (not where a closed belt meets itself) the deck runs round over the end, under the rails.
      const ends = [!(track.closed && a <= 0), !(track.closed && b >= track.total)];
      const da = on(a) + (ends[0] ? roll : 0);
      const db = on(b) - (ends[1] ? roll : 0);
      const rails = new THREE.Mesh(sweep(drawn, on(a), on(b), [BELT.rail(-1), BELT.rail(1)]), this.beltMat);
      const body = new THREE.Mesh(sweep(drawn, da, db, [BELT.frame]), this.beltMat);
      for (const m of [rails, body]) {
        m.castShadow = true;
        m.receiveShadow = true;
        this.scene.add(m);
      }
      const section = sectionOf((a + b) / 2);
      const map = this.deckTexture.clone();
      map.needsUpdate = true;
      const deckMat = mat('#ffffff', { map, side: THREE.DoubleSide });
      const deck = new THREE.Mesh(deckGeometry(drawn, da, db, vFrom), deckMat);
      deck.receiveShadow = true;
      this.scene.add(deck);
      for (const [end, s, way] of [[ends[0], da, -1], [ends[1], db, 1]] as const) {
        if (!end) continue;
        const wrap = new THREE.Mesh(endWrap(drawn.at(s), s, way, vFrom), deckMat);
        wrap.castShadow = wrap.receiveShadow = true;
        this.scene.add(wrap);
      }
      this.decks.push({ map, travelled: (v) => travelled(v, section) });
    }
  }

  /**
   * A turntable turns with the crate crossing it, its deck lined up with the way the crate is going, and stays as the
   * last crate left it.
   */
  private updateTurntables(view: SceneView): void {
    for (const t of this.turntables) {
      const c = view.crates.find((k) => k.heading !== undefined && Math.hypot(k.x - t.at.x, k.y - t.at.y) < TURNTABLE.radius * S);
      if (!c) continue;
      const want = -facing(c)!;
      // Its deck runs either way: turn the shorter way to whichever end lines up.
      let d = Math.atan2(Math.sin(want - t.plate.rotation.y), Math.cos(want - t.plate.rotation.y));
      if (Math.abs(d) > Math.PI / 2) d -= Math.sign(d) * Math.PI;
      t.plate.rotation.y += d;
    }
  }

  /**
   * The operator types, hands tapping out of step, and every PERSON.sipEvery seconds lifts the mug from beside the
   * keyboard for a sip, head tipped back, then puts it down and types on. `t` in ms.
   */
  private updateOperator(t: number): void {
    const o = this.person;
    if (!o) return;
    const right = o.arms[1];
    const pose = (arm: (typeof o.arms)[number], q: Pose3) => {
      arm.shoulder.rotation.z = q.sz;
      arm.shoulder.rotation.x = q.sx;
      arm.elbow.rotation.z = q.ez;
    };
    const handAt = () => {
      o.body.updateMatrixWorld(true);
      return right.hand.getWorldPosition(new THREE.Vector3());
    };
    // Where the mug stands: just out from the right hand as it reaches for it, on the desk.
    if (!o.grip) {
      pose(right, PERSON.reach);
      const hand = handAt();
      o.grip = new THREE.Vector3(0.05, DESK_TOP + MUG.h / 2 - hand.y, 0);
      o.rest = hand.add(o.grip);
    }
    const sec = t / 1000;
    const u = (sec % PERSON.sipEvery) / PERSON.sip;
    // Reach for the mug, lift it, drink, put it back where it was, back to the keys.
    const legs: [number, Pose3, Pose3][] = [
      [0.2, PERSON.type, PERSON.reach],
      [0.4, PERSON.reach, PERSON.drink],
      [0.6, PERSON.drink, PERSON.drink],
      [0.8, PERSON.drink, PERSON.reach],
      [1, PERSON.reach, PERSON.type],
    ];
    const leg = u < 1 ? legs.findIndex(([end]) => u < end) : -1;
    const ease = (f: number) => f * f * (3 - 2 * f);
    const mix = (a: Pose3, b: Pose3, f: number): Pose3 => ({ sz: a.sz + (b.sz - a.sz) * f, sx: a.sx + (b.sx - a.sx) * f, ez: a.ez + (b.ez - a.ez) * f });
    const tap = (i: number) => -Math.max(0, Math.sin(sec * PERSON.tapRate + i * 2.1)) * 0.07;
    pose(o.arms[0], { ...PERSON.type, ez: PERSON.type.ez + tap(0) });
    let drinking = 0;
    if (leg < 0) pose(right, { ...PERSON.type, ez: PERSON.type.ez + tap(1) });
    else {
      const [end, a, b] = legs[leg];
      const f = ease((u - (leg ? legs[leg - 1][0] : 0)) / (end - (leg ? legs[leg - 1][0] : 0)));
      pose(right, mix(a, b, f));
      drinking = leg === 2 ? 1 : leg === 1 ? f : leg === 3 ? 1 - f : 0;
    }
    o.head.rotation.z = 0.3 * drinking;
    // In the hand from picking it up to setting it down; otherwise where it was put.
    const held = leg >= 1 && leg <= 3;
    o.mug.position.copy(held ? handAt().add(o.grip!) : o.rest!);
    o.mug.rotation.z = 0.5 * drinking;
  }


  /** Scrolls every belt's deck on by as far as its section has run. */
  private updateBelts(view: SceneView): void {
    for (const d of this.decks) d.map.offset.y = -d.travelled(view) / DECK.length;
  }

  /**
   * A junction, as Satisfactory builds them: a squat housing the belts run into (the kit's small machine, its tunnel
   * along the main belt), so crates pass through out of sight, with a doorway cut in its side wall wherever a branch
   * comes in or goes out.
   */
  private junction(j: (typeof JUNCTIONS)[number]): void {
    const s = j.main.project(j.at);
    const a = j.main.at(s - 1);
    const b = j.main.at(s + 1);
    const hut = put(model('machine'), j.at, BELT_LIFT, Math.abs(b.x - a.x) > Math.abs(b.y - a.y) ? 0 : 1);
    hut.scale.setScalar(HUT);
    this.scene.add(hut);
    // A doorway on the branch's side; with a branch on each side (a four-way), on both.
    const leg = ({ kind, track }: (typeof j.branches)[number]) => track.at(kind === 'splitter' ? 40 : track.total - 40);
    const p = leg(j.branches[0]);
    const side = Math.sign(new THREE.Vector3(p.x - j.at.x, 0, p.y - j.at.y).applyQuaternion(hut.quaternion.clone().invert()).z);
    const open = j.branches.length > 1 ? [-1, 1] : [side];
    hut.traverse((m) => {
      if (m instanceof THREE.Mesh) m.geometry = withDoorways(m.geometry, open);
    });
    // Inside, where the belts end at the walls, a turntable: a drum, and on it a round deck that turns with each crate
    // as it changes direction (see updateTurntables). Round, so it never reaches the walls whichever way it faces.
    const at = new THREE.Vector3(X(j.at.x), 0, Z(j.at.y));
    const drum = new THREE.Mesh(new THREE.CylinderGeometry(TURNTABLE.radius, TURNTABLE.radius, BELT_TOP - BELT_LIFT, 40), mat(TURNTABLE.drum));
    drum.position.copy(at).setY((BELT_TOP + BELT_LIFT) / 2 - 0.01);
    drum.receiveShadow = true;
    const plate = new THREE.Mesh(new THREE.CylinderGeometry(TURNTABLE.radius - 0.02, TURNTABLE.radius - 0.02, 0.02, 40), [
      mat(TURNTABLE.drum),
      mat('#ffffff', { map: this.turntableTexture }),
      mat(TURNTABLE.drum),
    ]);
    plate.position.copy(at).setY(BELT_TOP);
    plate.receiveShadow = true;
    plate.rotation.y = -Math.atan2(b.y - a.y, b.x - a.x);
    this.scene.add(drum, plate);
    this.turntables.push({ plate, at: j.at });
    // Raised with the belts, on a leg at each corner.
    const box = new THREE.Box3().setFromObject(hut);
    for (const x of [box.min.x + SUPPORT.inset, box.max.x - SUPPORT.inset]) {
      for (const z of [box.min.z + SUPPORT.inset, box.max.z - SUPPORT.inset]) this.post({ x: x * S, y: z * S }, BELT_LIFT);
    }
  }

  /**
   * The planet round the factory: Space Kit rocks (some with glowing ore), craters, a fallen meteor and old bones,
   * scattered on the ground at random (the same every load), clear of the platforms, the belts and the tube.
   */
  private wilds(): void {
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    const { factory, warehouse } = TUBE_LINE.mouths;
    const tube = { x: factory.x, y: factory.y - WILDS.clear, w: warehouse.x - factory.x, h: WILDS.clear * 2 };
    const near = (r: Rect, p: Point, by: number) => p.x > r.x - by && p.x < r.x + r.w + by && p.y > r.y - by && p.y < r.y + r.h + by;
    const placed: { p: Point; r: number }[] = [];
    const span = { x: -WILDS.beyond, y: -WILDS.beyond, w: WORLD_W + WILDS.beyond * 2, h: H + WILDS.beyond * 2 };
    const count = Math.round((WILDS.density * span.w * span.h) / 1e6);
    for (let i = 0; i < count * 25 && placed.length < count; i++) {
      const p = { x: span.x + rnd() * span.w, y: span.y + rnd() * span.h };
      const name = pick(WILDS.mix, rnd());
      const size = (name.startsWith('crater') ? 2.4 : name === 'meteorHalf' ? 1.6 : 1.1) * (0.6 + rnd() * 0.9);
      const r = (size * S) / 2;
      if (this.floorRects.some((f) => near(f, p, r + WILDS.clear)) || near(tube, p, r)) continue;
      if (ALL_TRACKS.some((t) => Math.hypot(t.at(t.project(p)).x - p.x, t.at(t.project(p)).y - p.y) < r + WILDS.clear)) continue;
      if (placed.some((q) => Math.hypot(q.p.x - p.x, q.p.y - p.y) < q.r + r)) continue;
      placed.push({ p, r });
      const o = put(spaceModel(name), p, -SLAB);
      o.rotation.y = rnd() * Math.PI * 2;
      o.scale.setScalar(size);
      this.scene.add(o);
    }
  }

  /** Whether floor point p (px) is on a platform's floor. */
  private onFloor(p: Point): boolean {
    return this.floorRects.some((r) => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h);
  }

  /** A post from the floor (or, with no floor there, the ground) up to height `top`. */
  private post(p: Point, top: number): void {
    const bottom = this.onFloor(p) ? 0 : -SLAB;
    this.posts.push(new THREE.Matrix4().compose(new THREE.Vector3(X(p.x), (top + bottom) / 2, Z(p.y)), new THREE.Quaternion(), new THREE.Vector3(SUPPORT.width, top - bottom, SUPPORT.width)));
  }

  /** Footprints of everything on the floor: belts, junctions, crate spots, the crane track, the hopper, your desk, the rail. */
  private collectObstacles(): void {
    const around = (p: Point, hw: number, hh: number): Rect => ({ x: p.x - hw, y: p.y - hh, w: hw * 2, h: hh * 2 });
    for (const track of ALL_TRACKS) {
      const { runs, corners } = laid(track);
      for (const r of runs) {
        const b = { x: r.a.x + r.ux * r.len, y: r.a.y + r.uy * r.len };
        this.obstacles.push({ x: Math.min(r.a.x, b.x) - 15, y: Math.min(r.a.y, b.y) - 15, w: Math.abs(b.x - r.a.x) + 30, h: Math.abs(b.y - r.a.y) + 30 });
      }
      for (const c of corners) this.obstacles.push(around(c.p, 15, 15));
    }
    for (const j of JUNCTIONS) this.obstacles.push(around(j.at, 20, 20));
    for (const zone of Object.values(NET)) for (const slot of zone.slots) this.obstacles.push(around(slot.pos, 20, 20));
    for (const slot of NET.working.slots) this.obstacles.push(around(slot.pos, 0.6 * MACHINE * S, 0.75 * MACHINE * S));
    for (const j of Object.values(JIB)) this.obstacles.push(around(j.post, 24, 24));
    for (const y of [STACKS.track.back, STACKS.track.front]) this.obstacles.push({ x: STACKS.track.left, y: y - STACKS.support.hd, w: STACKS.track.right - STACKS.track.left, h: STACKS.support.hd * 2 });
    for (const p of SPOTS) this.obstacles.push(around(p, 20, 20));
    this.obstacles.push(HOPPER, { x: OPERATOR.x - 12, y: OPERATOR.y - 22, w: 74, h: 44 });
    const { factory, warehouse } = TUBE_LINE.mouths;
    this.obstacles.push({ x: factory.x - (TUBE * S) / 2, y: factory.y - (TUBE * S) / 2, w: warehouse.x - factory.x + TUBE * S, h: TUBE * S });
  }

  /**
   * Each assembler is the kit's machine, big, straddling its belt: crates ride in one end of its tunnel and out the
   * other. The whole machine is the crate's to click while it is inside (see pick). Status beacons and a chimney
   * (its smoke is drawn by the overlay) sit on the roof. Each machine has its own materials so it can light up on hover and selection.
   */
  private machinesBuild(): void {
    for (const slot of NET.working.slots) {
      const body = put(model('machine-window'), slot.pos);
      body.scale.setScalar(MACHINE);
      this.scene.add(body);
      const on = (d: { x: number; z: number }) => ({ x: slot.pos.x + d.x * S, y: slot.pos.y + d.z * S });
      const beacons = ROOF.beacons.map((d) => this.beacon(on(d)));
      const lamps = beacons.map((b) => b.lens);
      const chimney = put(model('piston-thin-round'), on(ROOF.chimney), ROOF.chimney.y);
      chimney.scale.set(ROOF.chimney.width, ROOF.chimney.height, ROOF.chimney.width);
      this.scene.add(chimney);
      // The press hangs upside down from the ceiling inside, over the crate, where the window shows it.
      const press = put(model('piston-round'), slot.pos, INSIDE.ceiling);
      press.rotation.x = Math.PI;
      press.scale.set(INSIDE.press, 1, INSIDE.press);
      this.scene.add(press);
      const cogs = WALL_COGS.map((d) => {
        const cog = put(model('cog-a'), { x: slot.pos.x + d.x * S, y: slot.pos.y + WALL_COGS_Z * S }, d.y);
        cog.rotation.x = Math.PI / 2;
        cog.scale.setScalar(WALL_COG);
        this.scene.add(cog);
        return cog;
      }) as [THREE.Object3D, THREE.Object3D];
      cogs[1].rotation.y = COG_MESH;
      const parts = [body, chimney, press, ...cogs, ...beacons.map((b) => b.post)];
      // Materials of its own, so it lights up alone (the lenses keep the shared lamp materials).
      for (const part of parts)
        part.traverse((o) => {
          if (o instanceof THREE.Mesh && !lamps.includes(o)) o.material = (o.material as THREE.MeshStandardMaterial).clone();
        });
      const slide = ['arm', 'top'].map((name) => press.getObjectByName(name)!);
      this.machines.push({ body, parts, lamps, press: slide, cogs });
    }
  }

  /**
   * The kit's warning light on its post. Its lens is split off into a mesh of its own, so it can be lit in the
   * machine's colour (the post keeps the kit's texture).
   */
  private beacon(p: Point): { post: THREE.Object3D; lens: THREE.Mesh } {
    const b = put(model('warning-orange'), p, ROOF.edge);
    b.scale.setScalar(ROOF.beacon);
    let lens: THREE.Mesh | undefined;
    b.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || lens) return;
      const src = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
      const pos = src.getAttribute('position');
      const post: number[] = [];
      const glass: number[] = [];
      for (let v = 0; v < pos.count; v += 3) {
        const y = (pos.getY(v) + pos.getY(v + 1) + pos.getY(v + 2)) / 3;
        (y > LENS_FROM ? glass : post).push(v, v + 1, v + 2);
      }
      o.geometry = subset(src, post);
      lens = new THREE.Mesh(subset(src, glass), this.lamps.off);
      lens.position.copy(o.position);
      lens.quaternion.copy(o.quaternion);
      lens.scale.copy(o.scale);
      o.parent!.add(lens);
    });
    this.scene.add(b);
    return { post: b, lens: lens! };
  }

  /**
   * The kit's hopper on yellow legs either side of the intake belt, over a stretch of belt that runs on into the
   * intake: new crates fall into its mouth from above and drop out of it onto that belt (see updateCrates).
   */
  private hopper(): void {
    const c = { x: HOPPER.x + HOPPER.w / 2, y: HOPPER.y + HOPPER.h / 2 };
    const h = put(model('hopper-square'), c, HOPPER_RAISE);
    h.scale.setScalar(HOPPER_SCALE);
    this.scene.add(h);
    for (const side of [-1, 1]) {
      const leg = put(model('structure-yellow-tall'), { x: c.x + side * HOPPER_LEG, y: c.y });
      leg.scale.y = (HOPPER_RAISE + RIM.top * HOPPER_SCALE) / 2;
      this.scene.add(leg);
    }
    // The belt under the funnel, running on into the intake's: its deck moves with the intake belt's first section.
    const len = HOPPER_DROP.y - HOPPER.y;
    const intake = NET.intake.track;
    this.belt(new Track([{ x: HOPPER_DROP.x, y: HOPPER.y }, HOPPER_DROP]), 0, len, () => intake.sectionOf(0), (v, section) => v.travelled(intake, section), -len);
  }

  /**
   * You, the operator, beside the front of the dock: sitting at a desk with a monitor, in a hard hat, typing, now and
   * then reaching for a sip of coffee (see updateOperator). Built facing the desk (+x); limbs are capsules.
   */
  private operator(): void {
    const at = (dx: number, dy: number) => ({ x: X(OPERATOR.x + dx), z: Z(OPERATOR.y + dy) });
    const suit = mat(KIT.orange);
    const dark = mat(KIT.dark);
    const skin = mat(PERSON.skin);
    const limb = (r: number, len: number, m: THREE.Material) => {
      const o = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, 10), m);
      o.castShadow = true;
      return o;
    };
    const person = new THREE.Group();
    const p = at(PERSON.at, 0);
    person.position.set(p.x, 0, p.z);
    // Chair: a seat on a post and a foot, its back behind.
    const seat = box(0.34, 0.05, 0.36, dark);
    seat.position.set(0.02, 0.44, 0);
    const back = box(0.05, 0.36, 0.32, dark);
    back.position.set(-0.17, 0.66, 0);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.4, 8), dark);
    post.position.set(0.02, 0.22, 0);
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 0.03, 16), dark);
    foot.position.set(0.02, 0.015, 0);
    person.add(seat, back, post, foot);
    // Legs: thighs forward along the seat, shins down under the desk.
    for (const side of [-1, 1]) {
      const thigh = limb(0.065, 0.26, dark);
      thigh.rotation.z = -Math.PI / 2;
      thigh.position.set(0.15, 0.52, side * 0.09);
      const shin = limb(0.055, 0.36, dark);
      shin.position.set(0.31, 0.27, side * 0.09);
      const boot = box(0.16, 0.07, 0.09, dark);
      boot.position.set(0.35, 0.035, side * 0.09);
      person.add(thigh, shin, boot);
    }
    const torso = limb(0.14, 0.24, suit);
    torso.position.set(0.02, 0.77, 0);
    torso.rotation.z = -0.08;
    torso.scale.z = 1.25;
    const head = new THREE.Group();
    head.position.set(0.05, 1.04, 0);
    const face = new THREE.Mesh(new THREE.SphereGeometry(0.1, 16, 12), skin);
    face.position.y = 0.08;
    // A hard hat: a tall dome with a ridge over the top, a lip all round and a short peak at the front.
    const yellow = mat(KIT.amber);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(0.115, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), yellow);
    dome.position.y = 0.1;
    dome.scale.y = 1.15;
    const ridge = new THREE.Mesh(new THREE.TorusGeometry(0.115, 0.012, 6, 16, Math.PI), yellow);
    ridge.position.y = 0.1;
    ridge.scale.y = 1.15;
    const lip = new THREE.Mesh(new THREE.CylinderGeometry(0.125, 0.125, 0.012, 20), yellow);
    lip.position.y = 0.1;
    const peak = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.012, 16, 1, false, 0, Math.PI), yellow);
    peak.position.set(0.06, 0.1, 0);
    for (const o of [face, dome, ridge, lip, peak]) o.castShadow = true;
    head.add(face, dome, ridge, lip, peak);
    person.add(torso, head);
    // Arms: shoulder and elbow joints turned by updateOperator; z is the arm's swing forward and up.
    const arms = [-1, 1].map((side) => {
      const shoulder = new THREE.Group();
      shoulder.position.set(0.03, 0.96, side * 0.2);
      const upper = limb(0.05, PERSON.arm, suit);
      upper.position.y = -PERSON.arm / 2;
      const elbow = new THREE.Group();
      elbow.position.y = -PERSON.arm;
      const fore = limb(0.045, PERSON.arm, suit);
      fore.position.y = -PERSON.arm / 2;
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.045, 10, 8), skin);
      hand.position.y = -PERSON.arm - 0.02;
      elbow.add(fore, hand);
      shoulder.add(upper, elbow);
      person.add(shoulder);
      return { shoulder, elbow, hand };
    });
    this.scene.add(person);
    // On the desk: a keyboard under the hands and a mug by the right one.
    const keys = box(0.14, 0.02, 0.36, mat(KIT.groundDark));
    keys.position.set(p.x + PERSON.keys, DESK_TOP + 0.01, p.z);
    const mug = new THREE.Group();
    const red = mat(KIT.red);
    const cup = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.058, MUG.h, 14), red);
    const coffee = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.056, 0.005, 14), mat('#3b2416'));
    coffee.position.y = MUG.h / 2 - 0.004;
    const handle = new THREE.Mesh(new THREE.TorusGeometry(0.035, 0.012, 6, 10), red);
    handle.position.z = 0.068;
    for (const o of [cup, handle]) o.castShadow = true;
    mug.add(cup, coffee, handle);
    this.scene.add(keys, mug);
    this.person = { body: person, head, arms, mug };
    this.updateOperator(0);
    const d = at(40, 0);
    const desk = box(0.6, 0.06, 1.1, mat(KIT.lavender));
    desk.position.set(d.x, 0.62, d.z);
    this.scene.add(desk);
    for (const dz of [-0.48, 0.48]) {
      const leg = box(0.5, 0.6, 0.06, mat(KIT.purple));
      leg.position.set(d.x, 0.3, d.z + dz);
      this.scene.add(leg);
    }
    const screen = put(model('screen-small'), { x: OPERATOR.x + 44, y: OPERATOR.y }, 0.65, 3);
    screen.scale.setScalar(0.6);
    this.scene.add(screen);
  }

  /**
   * The pneumatic tube: the kit's glass pipe from the freight station to the warehouse, with an upturned elbow at each
   * end whose open mouth cranes drop crates into and catch them out of.
   */
  private tube(): void {
    let glass: THREE.Material | undefined;
    model('pipe-glass-large-long').traverse((o) => {
      if (o instanceof THREE.Mesh && (o.material as THREE.Material).transparent) glass = (o.material as THREE.MeshStandardMaterial).clone();
    });
    if (glass) glass.opacity = 0.3;
    // The kit's glass is nearly invisible from up here: a little more of it shows. It lives on its own layer, so only
    // the faint part of the sun casts its shadow (see lights).
    const glaze = (piece: THREE.Object3D) =>
      piece.traverse((o) => {
        if (!(o instanceof THREE.Mesh) || !(o.material as THREE.Material).transparent) return;
        o.material = glass ?? o.material;
        o.castShadow = true;
        o.layers.set(GLASS_LAYER);
      });
    for (const end of ['factory', 'warehouse'] as const) {
      // The kit's bend turned up on its end: its mouth (BEND.mouth along from its origin) points at the sky, and its
      // other end runs back level into the straight pipe.
      const m = TUBE_LINE.mouths[end];
      const dir = end === 'factory' ? 1 : -1;
      const elbow = model('pipe-glass-large-bend');
      elbow.scale.setScalar(TUBE);
      elbow.rotation.order = 'YXZ';
      elbow.rotation.set(Math.PI / 2, end === 'factory' ? 0 : Math.PI, 0);
      elbow.position.set(X(m.x) - dir * BEND.mouth * TUBE, TUBE / 2, Z(m.y) - (dir * TUBE) / 2);
      glaze(elbow);
      this.scene.add(elbow);
    }
    const [from, to] = TUBE_SPAN;
    const n = Math.ceil((to - from) / (2 * S));
    const each = (to - from) / n;
    for (let k = 0; k < n; k++) {
      const piece = put(model('pipe-glass-large-long'), { x: from + each * (k + 0.5), y: TUBE_LINE.mouths.factory.y });
      piece.scale.set(each / (2 * S), TUBE, TUBE);
      glaze(piece);
      this.scene.add(piece);
    }
  }


  /** The kit's chain and magnet, hung from `top`. */
  private lift(top: number): Pick<CraneRig, 'top' | 'lift' | 'chain' | 'magnet'> {
    const lift = model('crane-lift');
    this.scene.add(lift);
    return { top, lift, chain: lift.getObjectByName('chain')!, magnet: lift.getObjectByName('magnet')! };
  }

  /** The kit's jib crane on a post; its arm swings round to whatever it is lifting. */
  private jib(post: Point, scale: number): CraneRig {
    const crane = put(model('crane'), post);
    crane.scale.setScalar(scale);
    this.scene.add(crane);
    return { ...this.lift(3 * scale), post, arm: crane.getObjectByName('arm')! };
  }

  /**
   * The warehouse crane, all kit parts: a jib crane on a track along each of the back and front edges, their arms
   * joined across the field, never swinging. The supports run along the tracks and the lift runs out along the arm.
   */
  private trackCrane(r: { left: number; right: number; back: number; front: number }): CraneRig {
    const n = Math.round(X(r.right - r.left));
    for (const y of [r.back, r.front]) {
      for (let k = 0; k < n; k++) {
        const piece = put(model('conveyor-bars-stripe'), { x: r.left + ((r.right - r.left) / n) * (k + 0.5), y });
        piece.scale.set(X(r.right - r.left) / n, 1, TRACK_CRANE);
        this.scene.add(piece);
      }
    }
    const carriage = new THREE.Group();
    // Two kit cranes face each other, one on each track, their arms stretched to meet halfway: each end of the span,
    // counterweight and all, is the kit crane's.
    const [crane, support] = [
      { y: r.back, turn: 2 },
      { y: r.front, turn: 0 },
    ].map(({ y, turn }) => {
      const half = put(model('crane'), { x: 0, y }, 0.25, turn);
      half.scale.setScalar(TRACK_CRANE);
      const arm = half.getObjectByName('arm')!;
      arm.scale.set(1.6, 1.6, 1);
      // Everything past the boom's midpoint (the tip) moves out, so the counterweight keeps its shape. The tip's
      // chamfered cap (its last 0.05) is pressed flat onto the full-width end, so the two arms meet flush.
      const extra = Z(r.front - r.back) / 2 / TRACK_CRANE - ARM_END;
      arm.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        o.geometry = o.geometry.clone();
        const at = o.geometry.getAttribute('position') as THREE.BufferAttribute;
        for (let i = 0; i < at.count; i++) if (at.getZ(i) < -1.5) at.setZ(i, Math.max(at.getZ(i), -ARM_END) - extra);
        o.geometry.computeBoundingSphere();
      });
      return half;
    });
    carriage.add(crane, support);
    // Built parked, so the floor's title is placed where the supports don't hide it.
    carriage.position.x = X(STACKS.home.x);
    this.scene.add(carriage);
    return { ...this.lift(0.25 + 3 * TRACK_CRANE), carriage };
  }

  /**
   * Moves the camera so floor px [camX, camX + W] x [0, H] fills the view: the frustum is fitted around the floor's
   * corners (and a little headroom for what stands on it) as the camera sees them, keeping the page's aspect.
   */
  private aim(camX: number): void {
    const target = new THREE.Vector3(X(camX + W / 2), 0, Z(H / 2));
    const dir = new THREE.Vector3(Math.sin(YAW) * Math.cos(ELEVATION), Math.sin(ELEVATION), Math.cos(YAW) * Math.cos(ELEVATION));
    this.camera.position.copy(target).addScaledVector(dir, 100);
    this.camera.lookAt(target);
    this.camera.updateMatrixWorld();
    const inv = this.camera.matrixWorldInverse;
    let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const [x, z] of [[camX, 0], [camX + W, 0], [camX, H], [camX + W, H]]) {
      for (const y of [0, 1]) {
        const v = new THREE.Vector3(X(x), y, Z(z)).applyMatrix4(inv);
        [x0, x1, y0, y1] = [Math.min(x0, v.x), Math.max(x1, v.x), Math.min(y0, v.y), Math.max(y1, v.y)];
      }
    }
    const aspect = W / H;
    const half = Math.max((x1 - x0) / 2, ((y1 - y0) / 2) * aspect) * FIT;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    Object.assign(this.camera, { left: cx - half, right: cx + half, top: cy + half / aspect, bottom: cy - half / aspect });
    this.camera.updateProjectionMatrix();
  }

  /**
   * A row of plates painted flat on a platform's floor, `height` px tall: area titles and the like, so they lie in
   * the floor's perspective. It goes as low on the platform as it can (nothing stands in front of the front edge to
   * hide it), at the first spot clear of everything on the floor; or, `on` its back wall, on the wall. Repainted only when its text changes.
   */
  floorLabel(id: string, area: Rect, plates: FloorPlate[], on: 'floor' | 'wall' = 'floor'): void {
    const height = on === 'wall' ? WALL.label : 22;
    const key = JSON.stringify(plates);
    const old = this.decals.get(id);
    if (old?.key === key) return;
    if (old) {
      this.scene.remove(old.mesh);
      (old.mesh.material as THREE.MeshBasicMaterial).map?.dispose();
      old.mesh.geometry.dispose();
    }
    if (!plates.length) {
      this.decals.delete(id);
      return;
    }
    const k = 6;
    const font = `800 ${Math.round(height * 0.58 * k)}px system-ui, sans-serif`;
    const canvas = document.createElement('canvas');
    const g = canvas.getContext('2d')!;
    g.font = font;
    const gap = 8 * k;
    const pad = 9 * k;
    const widths = plates.map((p) => Math.ceil(g.measureText(p.text).width) + pad * 2);
    canvas.width = widths.reduce((a, b) => a + b, 0) + gap * (plates.length - 1);
    canvas.height = height * k;
    g.font = font;
    g.textBaseline = 'middle';
    let x = 0;
    plates.forEach((p, i) => {
      fillSquircle(g, x, 0, widths[i], canvas.height, RADIUS.small * k, p.fill);
      g.fillStyle = p.ink;
      g.fillText(p.text, x + pad, canvas.height / 2 + k);
      x += widths[i] + gap;
    });
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
    const w = canvas.width / k / S;
    const h = height / S;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: texture, transparent: true, toneMapped: false }));
    if (on === 'wall') {
      // On the platform's back wall, from its left end.
      // The warehouse's title clears its crane, parked at the left end of the wall.
      const inset = area === STACKS.platform ? STACKS.home.x + STACKS.support.hw + 140 - area.x : WALL.inset;
      mesh.position.set(X(area.x + inset) + w / 2, WALL.labelY, Z(area.y) + WALL.origin - WALL.face + 0.01);
    } else {
      mesh.rotation.x = -Math.PI / 2;
      // Placed by its first plate (the platform's title) alone, so the title stays put when plates join it in line.
      const at = this.clearSpot(area, widths[0] / k, height);
      mesh.position.set(X(at.x) + w / 2, 0.012, Z(at.y) + h / 2);
      mesh.receiveShadow = true;
    }
    this.scene.add(mesh);
    this.decals.set(id, { key, mesh });
  }

  /**
   * Top-left of the lowest, then leftmost, w x h px spot on a platform that is clear of everything standing on it
   * and that the camera sees whole: nothing in front of it, from the camera's side, hides any part of it.
   */
  private clearSpot(area: Rect, w: number, h: number): Point {
    const margin = 6;
    const free = (x: number, y: number) =>
      !this.obstacles.some((o) => x < o.x + o.w + margin && x + w + margin > o.x && y < o.y + o.h + margin && y + h + margin > o.y);
    this.scene.updateMatrixWorld();
    const toCamera = new THREE.Vector3(Math.sin(YAW) * Math.cos(ELEVATION), Math.sin(ELEVATION), Math.cos(YAW) * Math.cos(ELEVATION));
    const seen = (x: number, y: number) =>
      [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1].every((fx) =>
        [0, 1].every((fy) => {
          const p = new THREE.Vector3(X(x + w * fx), 0.012, Z(y + h * fy));
          this.raycaster.set(p.clone().addScaledVector(toCamera, 60), toCamera.clone().negate());
          const hit = this.raycaster.intersectObjects(this.occluders, true)[0];
          return !hit || hit.distance > 59.9;
        }),
      );
    for (let y = area.y + area.h - h - 8; y > area.y + 8; y -= 6) {
      for (let x = area.x + 12; x + w < area.x + area.w - 8; x += 6) if (free(x, y) && seen(x, y)) return { x, y };
    }
    return { x: area.x + 12, y: area.y + area.h - h - 8 };
  }

  /** Floor point and height to overlay px (the overlay keeps the 2D floor's W x H coordinates). */
  toScreen(p: Point, height = 0): Point {
    const v = new THREE.Vector3(X(p.x), height, Z(p.y)).project(this.camera);
    return { x: ((v.x + 1) / 2) * W, y: ((1 - v.y) / 2) * H };
  }

  /** Overlay px to the floor point under it at a given height. */
  toFloor(screen: Point, height = BELT_TOP): Point {
    this.raycaster.setFromCamera(new THREE.Vector2((screen.x / W) * 2 - 1, 1 - (screen.y / H) * 2), this.camera);
    const hit = new THREE.Vector3();
    this.raycaster.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -height), hit);
    return { x: hit.x * S, y: hit.z * S };
  }

  /** The crate under an overlay px, if any. */
  /**
   * The crate under an overlay px, if any: a crate box first, then a machine (the crate inside it), then, forgiving
   * crates on the move, the nearest crate within PICK_RADIUS px on screen.
   */
  pick(screen: Point): string | null {
    const view = this.lastView;
    if (!view) return null;
    this.raycaster.setFromCamera(new THREE.Vector2((screen.x / W) * 2 - 1, 1 - (screen.y / H) * 2), this.camera);
    const hits = this.raycaster.intersectObjects([...this.crates.values(), ...this.machines.flatMap((m) => m.parts)].filter((o) => o.visible && o.userData.pickable !== false), true);
    for (const h of hits) {
      let o: THREE.Object3D | null = h.object;
      while (o && !this.crateMeshes.has(o) && !this.machines.some((m) => m.parts.includes(o!))) o = o.parent;
      if (!o) continue;
      if (this.crateMeshes.has(o)) return this.crateMeshes.get(o)!;
      const inside = view.machines[this.machines.findIndex((m) => m.parts.includes(o!))]?.crate;
      if (inside) return inside.id;
    }
    let best: { id: string; d: number } | null = null;
    for (const c of view.crates) {
      if (c.covered || c.falling || c.phase === 'tube' || c.phase === 'toFreight') continue;
      const p = this.toScreen({ x: c.x, y: c.y }, World3D.crateBase(c) + LEVEL / 2);
      const d = Math.hypot(p.x - screen.x, p.y - screen.y);
      if (d < PICK_RADIUS && (!best || d < best.d)) best = { id: c.id, d };
    }
    return best?.id ?? null;
  }

  /**
   * Crates turn with the belt under them, as if stuck to it, near enough square to it: round a corner by about the
   * quarter turn the belt makes, settling a degree or two off square (each corner its own, easing in over the turn).
   * Getting onto a belt (off a crane, or shoved onto another belt at a junction) a crate keeps the square facing
   * nearest the way it was facing. Called every frame the scene moves (render does).
   */
  turnCrates(view: SceneView): void {
    const quarter = Math.PI / 2;
    for (const k of view.crates) {
      const c = { ...k, heading: facing(k) };
      const st = this.yaws.get(c.id) ?? { yaw: 0, skew: { from: 0, to: 0, turned: 0, corners: 0 } };
      if (c.heading === undefined) {
        st.heading = st.quarter = undefined;
      } else {
        // Floor angles run clockwise seen from above (y is south); yaw runs anticlockwise.
        const d = st.heading === undefined ? Infinity : Math.atan2(Math.sin(c.heading - st.heading), Math.cos(c.heading - st.heading));
        const k = st.skew;
        if (st.quarter === undefined || Math.abs(d) > MAX_BELT_TURN) {
          st.quarter = Math.round((st.yaw - skewOf(k) + c.heading) / quarter);
        } else if (d) {
          if (!k.turned) Object.assign(k, { from: skewOf(k), to: wobble(c.id, ++k.corners) });
          k.turned += Math.abs(d);
          if (k.turned >= quarter * 0.98) Object.assign(k, { from: k.to, turned: 0 });
        }
        st.yaw = st.quarter * quarter - c.heading + skewOf(k);
        st.heading = c.heading;
      }
      this.yaws.set(c.id, st);
    }
  }

  /** Where a crate's base sits in world units, from the scene's view of it. */
  static crateBase(c: ViewCrate): number {
    // Hanging over one of the tube's mouths it never comes down: it is dropped in, or caught, in mid-air.
    if (c.stands === 'mouth') return CARRY;
    const rest = (c.stands === 'floor' ? 0 : BELT_TOP) + c.level * LEVEL;
    // Blended by how far it is lifted: once up, what is under it (belt, floor, pile) no longer matters, so it never
    // jumps as the crane carries it from one to the other.
    // (Off the top of a pile taller than the carrying height, it is carried no lower than it was.)
    return rest + (Math.max(CARRY, rest) - rest) * c.lift;
  }

  render(view: SceneView, t: number, opts: { hover: string | null; selected: string | null }): void {
    this.lastView = view;
    this.aim(view.camX);
    this.turnCrates(view);
    this.updateCrates(view, opts);
    this.updateMachines(view, t, opts);
    this.updateCranes(view);
    this.updateBelts(view);
    this.updateOperator(t);
    this.updateTurntables(view);
    this.renderer.render(this.scene, this.camera);
  }

  private updateCrates(view: SceneView, opts: { hover: string | null; selected: string | null }): void {
    const seen = new Set<string>();
    for (const c of view.crates) {
      seen.add(c.id);
      let o = this.crates.get(c.id);
      if (!o) {
        o = model('box-large');
        o.scale.setScalar(CRATE_SCALE);
        // Each crate gets its own material so it can dim, glow on hover and fade in searches.
        o.traverse((m) => {
          if (m instanceof THREE.Mesh) m.material = (m.material as THREE.MeshStandardMaterial).clone();
        });
        o.userData.pickable = true;
        this.crates.set(c.id, o);
        this.crateMeshes.set(o, c.id);
        this.scene.add(o);
      }
      this.placeCrate(o, c);
      o.userData.pickable = c.phase !== 'tube' && c.phase !== 'toFreight' && !c.falling;
      const glow = c.id === opts.selected ? 0.55 : c.id === opts.hover ? 0.3 : 0;
      o.traverse((m) => {
        if (!(m instanceof THREE.Mesh)) return;
        const material = m.material as THREE.MeshStandardMaterial;
        material.emissive.set(c.id === opts.selected ? KIT.amber : '#ffffff');
        material.emissiveIntensity = glow;
        material.color.setScalar(c.faded ? 0.3 : c.crate.zone === 'storage' ? 0.55 : 1);
      });
    }
    for (const [id, o] of this.crates) {
      if (seen.has(id)) continue;
      this.scene.remove(o);
      this.crates.delete(id);
      this.yaws.delete(id);
      this.crateMeshes.delete(o);
    }
  }

  /**
   * Puts a crate where the view has it. Two are animated here: a new crate falls from above, tumbling, into the
   * hopper's mouth and stays out of sight inside until it drops onto the belt below; and a crate rides the freight
   * tube, tumbling.
   */
  private placeCrate(o: THREE.Object3D, c: ViewCrate): void {
    o.visible = true;
    o.rotation.set(0, 0, 0);
    // Turns it about its middle, not its base (the model's origin).
    const spin = (x: number, y: number, z: number) => {
      o.rotation.set(x, y, z);
      const mid = new THREE.Vector3(0, LEVEL / 2, 0);
      o.position.add(mid).sub(mid.clone().applyEuler(o.rotation));
    };
    if (c.falling > 0) {
      const secs = (1 - c.falling) * HOPPER_FALL;
      if (secs < FALL.air) {
        // Tumbling through the air at a turn of its own, from rest and gathering speed, into the mouth.
        const u = secs / FALL.air;
        const mouth = HOPPER_RAISE + HOPPER_SCALE * 0.7;
        const r = tumbleOf(c.id);
        o.position.set(X(c.x), mouth + (FALL_FROM - mouth) * (1 - u * u), Z(c.y));
        spin(r[0] + r[3] * secs, r[1] + r[4] * secs, r[2] + r[5] * secs);
      } else if (secs < HOPPER_FALL - FALL.out) {
        // A moment inside, out of sight.
        o.visible = false;
      } else {
        // Out of the bottom of the funnel, upright, onto the belt.
        const u = (secs - (HOPPER_FALL - FALL.out)) / FALL.out;
        o.position.set(X(c.x), HOPPER_RAISE + (BELT_TOP - HOPPER_RAISE) * u * u, Z(c.y));
      }
      return;
    }
    const base = World3D.crateBase(c);
    if (!c.tube) {
      o.position.set(X(c.x), base, Z(c.y));
      spin(0, this.yaws.get(c.id)?.yaw ?? 0, 0);
      return;
    }
    // In the tube: down the sending elbow, along the straight run (wiggling, and now and then turning right over), and
    // up and out of the far mouth into the waiting magnet, upright and square again at either end.
    const d = c.tube.u * Tube.length;
    const p = tubePoint(c.tube.to, d);
    o.position.set(p.x, p.y - LEVEL / 2, p.z);
    const [from, to] = TUBE_SPAN;
    const run = Tube.length - TUBE_LINE.bend * 2;
    const along = Math.max(0, Math.min(1, (d - TUBE_LINE.bend) / run));
    const edge = Math.max(0, Math.min(1, (d - TUBE_LINE.bend) / TUBE_EASE, (Tube.length - TUBE_LINE.bend - d) / TUBE_EASE));
    const k = edge * edge * (3 - 2 * edge);
    if (!k) return;
    const dir = c.tube.to === 'warehouse' ? 1 : -1;
    const x = from + (to - from) * (dir > 0 ? along : 1 - along);
    const ride = tubeRideOf(c.id);
    const wave = (w: { size: number; every: number; at: number }) => k * w.size * Math.sin(x / w.every + w.at);
    spin(ride.roll * along * 2 * Math.PI + wave(ride.sway), k * ride.yaw * along, -dir * ride.flip * along * 2 * Math.PI + wave(ride.rock));
  }

  private updateMachines(view: SceneView, t: number, opts: { hover: string | null; selected: string | null }): void {
    view.machines.forEach((state, i) => {
      const m = this.machines[i];
      // The machine stands for the crate inside it: it lights up when that crate is pointed at or selected.
      const id = state.crate?.id;
      const glow = id && id === opts.selected ? 0.4 : id && id === opts.hover ? 0.22 : 0;
      for (const part of m.parts) part.traverse((o) => {
        if (!(o instanceof THREE.Mesh) || m.lamps.includes(o)) return;
        const material = o.material as THREE.MeshStandardMaterial;
        material.emissive.set(id === opts.selected ? KIT.amber : '#ffffff');
        material.emissiveIntensity = glow;
      });
      const lamp = state.mode === 'idle' ? this.lamps.off : state.mode === 'working' ? this.lamps.working : state.asked ? this.lamps.asked : Math.floor(t / 400) % 2 ? this.lamps.jammed : this.lamps.off;
      for (const l of m.lamps) l.material = lamp;
      this.workOn(m, i, state, t);
    });
  }

  /**
   * A working machine works on its crate in a loop of its own: the press stamps down on it, then the crate is lifted a
   * little and turned a quarter turn, while the gears on the wall turn. Jammed (on a prompt), the press sticks halfway,
   * the crate jolts and the gears shudder; one awaiting your reply, or idle, stands still.
   */
  private workOn(m: Machine, i: number, state: SceneView['machines'][number], t: number): void {
    const secs = t / 1000 + i * 0.9;
    const k = (secs % WORK.cycle) / WORK.cycle;
    const ease = (u: number) => u * u * (3 - 2 * u);
    const band = (from: number, to: number) => Math.max(0, Math.min(1, (k - from) / (to - from)));
    const working = state.mode === 'working';
    const stuck = state.mode === 'jammed' && !state.asked;
    const stamp = working ? ease(band(0, 0.15)) - ease(band(0.25, 0.4)) : stuck ? 0.5 + Math.sin(t / 40) * 0.04 : 0;
    for (const p of m.press) p.position.y = stamp * INSIDE.reach;
    const turn = working ? -t / 600 : stuck ? Math.sin(t / 60) * 0.08 : undefined;
    if (turn !== undefined) {
      m.cogs[0].rotation.y = turn;
      m.cogs[1].rotation.y = COG_MESH - turn;
    }
    const crate = state.crate && this.crates.get(state.crate.id);
    const at = state.pos;
    if (!crate || Math.abs(crate.position.x - X(at.x)) > 0.05 || Math.abs(crate.position.z - Z(at.y)) > 0.05) return;
    if (working) {
      const v = band(0.5, 0.85);
      crate.position.y += Math.sin(Math.PI * v) * WORK.lift;
      crate.rotation.y = (this.yaws.get(state.crate!.id)?.yaw ?? 0) + (Math.floor(secs / WORK.cycle) + ease(v)) * (Math.PI / 2);
    } else if (stuck) {
      crate.position.x += Math.sin(t / 37) * 0.03;
      crate.rotation.z = Math.sin(t / 53) * 0.04;
    }
  }

  private updateCranes(view: SceneView): void {
    for (const key of ['storage', 'freight', 'gantry'] as const) {
      const rig = this.cranes[key];
      const c = view.cranes[key];
      // The magnet sits on whatever it holds, or lowers from raised towards a crate on a belt when picking up.
      const held = c.holding ? view.crates.find((v) => v.id === c.holding) : undefined;
      const raised = rig.top - 1.4;
      // Over one of the tube's mouths it never lowers: it waits there to catch a crate at the height it carries one.
      const overMouth = Object.values(TUBE_LINE.mouths).some((m) => Math.abs(c.pos.x - m.x) < 1 && Math.abs(c.pos.y - m.y) < 1);
      // Reaching for a crate, it lowers onto that crate's top (on a belt, or up a pile), not through what is under it.
      const next = c.collecting ? view.crates.find((v) => v.id === c.collecting) : undefined;
      const reach = next ? World3D.crateBase(next) + LEVEL : BELT_TOP + LEVEL;
      const clawY = held ? World3D.crateBase(held) + LEVEL : overMouth ? CARRY + LEVEL : raised + (reach - raised) * c.claw;
      rig.lift.position.set(X(c.pos.x), rig.top, Z(c.pos.y));
      // The magnet's underside is 0.9 below its origin; the chain (1.1 long, from 0.25 down) stretches to reach it.
      const drop = rig.top - (clawY + 0.9);
      rig.magnet.position.y = -drop;
      rig.chain.scale.y = Math.max(0.05, (drop - 0.25) / 1.1);
      if (rig.arm && rig.post) rig.arm.rotation.y = Math.atan2(-(X(c.pos.x) - X(rig.post.x)), -(Z(c.pos.y) - Z(rig.post.y)));
      if (rig.carriage) rig.carriage.position.x = X(c.pos.x);
    }
  }
}

/** Assemblers are the kit's machine at this scale: its tunnel clears a crate, its roof is MACHINE_TOP high. */
const MACHINE = 1.9;
export const MACHINE_TOP = 1.29 * MACHINE;
/**
 * On an assembler's roof, offsets from its centre (world units; +z faces the camera): a short chimney standing on the
 * hatch on the kit model's roof (centred 0.16, -0.285 and 1.27 up in its own units; the kit's thin round piston,
 * upright) and two warning beacons in a row along the roof's edge over the end crates go in at (-x, which faces the
 * camera), standing on the roof (about 1.22 up there, in the model's units), at this scale. The pair sits a little
 * forward of the belt's line: the roof's front curves down toward the camera and its back curves away, so the end
 * looks longer at the front, and a pair centred on the belt looks pushed back.
 */
const ROOF = {
  chimney: { x: 0.16 * MACHINE, z: -0.285 * MACHINE, y: 1.27 * MACHINE, width: 0.9, height: 0.6 },
  beacon: 0.75,
  beacons: [
    { x: -0.95, z: -0.48 },
    { x: -0.95, z: 0.72 },
  ],
  edge: 1.22 * MACHINE,
};
/**
 * Inside an assembler: the ceiling (the kit model's roof is 1.207 up inside), the press's width (the kit's round
 * piston, hung upside down at full height) and how far its rod slides down to stamp on the crate on the belt below.
 */
const INSIDE = { ceiling: 1.207 * MACHINE, press: 0.5, reach: 1.207 * MACHINE - 1 - (BELT_TOP + LEVEL) };
/** A working machine's loop (s), and how high it lifts the crate to turn it. */
const WORK = { cycle: 2.6, lift: 0.12 };
/**
 * Two meshing gears (the kit's cog-a, 8 teeth: tips 0.507 and roots 0.398 out, so they sit tips-to-roots apart) one
 * above the other on the strip of side wall left of the window, standing out from the wall (the kit model's side is
 * 0.75 out), at this scale.
 */
const WALL_COG = 0.55;
const WALL_COGS_Z = 0.75 * MACHINE + 0.15 * WALL_COG;
const WALL_COGS = [
  { x: -0.88, y: 1.5 },
  { x: -0.88, y: 1.5 - (0.507 + 0.398) * WALL_COG - 0.01 },
];
/** The second gear's turn at rest: half a tooth (of 8) on, so its gap meets the first gear's tooth. */
const COG_MESH = Math.PI / 8;
/** The warning light's lens: everything above this height of the kit model. */
const LENS_FROM = 0.93;

/** Where an assembler's smoke comes out: the top of its chimney. */
export function chimneyTop(pos: Point): { at: Point; height: number } {
  return { at: { x: pos.x + ROOF.chimney.x * S, y: pos.y + ROOF.chimney.z * S }, height: ROOF.chimney.y + ROOF.chimney.height };
}
/**
 * A belt's cross-section, world units across (from its middle) and up: a frame under the deck, and a rail along
 * each side standing a little proud of it, so a crate rides between the rails.
 */
const BELT = {
  color: '#6d6d94',
  frame: [[-0.44, BELT_LIFT], [0.44, BELT_LIFT], [0.44, BELT_TOP - 0.02], [-0.44, BELT_TOP - 0.02]] as Profile,
  rail: (side: number): Profile => [[side * 0.43, BELT_TOP - 0.12], [side * 0.5, BELT_TOP - 0.12], [side * 0.5, BELT_TOP + 0.05], [side * 0.43, BELT_TOP + 0.05]],
};
/** The deck between the rails: half its width (world units), and how long its texture runs before repeating (px). */
const DECK = { half: 0.43, length: 60 };
/**
 * The hopper stands this high (world units), at this scale, on legs bolted to its sides: flat against the band
 * round the kit model (RIM.half out from its centre, up to RIM.top). A leg frame's posts are RIM.post thick each side.
 */
const HOPPER_RAISE = 1.1;
const HOPPER_SCALE = 1.6;
const RIM = { half: 0.56, top: 0.76, post: 0.15 };
const HOPPER_LEG = (RIM.half * HOPPER_SCALE + RIM.post) * S;
/**
 * A new crate falls from rest from this high (just above the top of the view). Of its time in the hopper
 * (HOPPER_FALL) it spends this long (s) in the air and this long dropping out of the bottom; it waits inside between.
 */
const FALL_FROM = 16;
const FALL = { air: 1.8, out: 0.3 };

/** Random numbers in [0, 1) seeded from a string: the same crate gets the same ones every frame. */
function seeded(key: string): () => number {
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909);
    return ((h >>> 0) % 10000) / 10000;
  };
}

/** A crate's own tumble as it falls: starting angles, then turn rates (rad/s), about x, y and z. */
function tumbleOf(id: string): number[] {
  const next = seeded(id);
  const rate = (lo: number, hi: number) => (lo + (hi - lo) * next()) * (next() < 0.5 ? -1 : 1);
  return [next() * 6.28, next() * 6.28, next() * 6.28, rate(3, 7), rate(1, 3), rate(3, 7)];
}

/**
 * A crate's own ride through the freight tube: mostly a wiggle (rocking end to end and side to side, at its own pace),
 * a turn of its own about the vertical, and only rarely a whole flip end over end or a barrel roll.
 */
function tubeRideOf(id: string) {
  const next = seeded(`${id}:tube`);
  const sign = () => (next() < 0.5 ? -1 : 1);
  const flip = next() < TUBE_RIDE.flip ? 1 : 0;
  return {
    flip,
    roll: !flip && next() < TUBE_RIDE.roll ? sign() : 0,
    yaw: sign() * next() * Math.PI,
    rock: { size: 0.2 + 0.25 * next(), every: 40 + 40 * next(), at: next() * 6.28 },
    sway: { size: 0.1 + 0.2 * next(), every: 50 + 50 * next(), at: next() * 6.28 },
  };
}
/**
 * The middle of a crate `d` px along a trip through the tube to `to`, world units: from over the sending mouth (at the
 * height cranes carry crates) down into the elbow, round its bend, along the straight run, and round and up the other.
 * Its elbows are the same length of trip each, TUBE_LINE.bend px, however long they are in world units.
 */
function tubePoint(to: TubeEnd, d: number): THREE.Vector3 {
  const r = BEND.radius * TUBE;
  const centre = TUBE / 2;
  const top = CARRY + LEVEL / 2;
  const z = Z(TUBE_LINE.mouths.factory.y);
  // One elbow, from its mouth (t = 0, over it in the air) to where it levels out (t = 1), as x out from the mouth and height.
  const elbow = (t: number) => {
    const drop = top - (centre + r);
    const arc = (Math.PI / 2) * r;
    const s = t * (drop + arc);
    if (s <= drop) return { out: 0, y: top - s };
    const a = ((s - drop) / arc) * (Math.PI / 2);
    return { out: r - r * Math.cos(a), y: centre + r - r * Math.sin(a) };
  };
  const sending = TUBE_LINE.mouths[to === 'warehouse' ? 'factory' : 'warehouse'];
  const far = TUBE_LINE.mouths[to];
  const dir = Math.sign(far.x - sending.x);
  const bend = TUBE_LINE.bend;
  const run = Tube.length - bend * 2;
  if (d <= bend) {
    const e = elbow(d / bend);
    return new THREE.Vector3(X(sending.x) + dir * e.out, e.y, z);
  }
  if (d >= bend + run) {
    const e = elbow((Tube.length - d) / bend);
    return new THREE.Vector3(X(far.x) - dir * e.out, e.y, z);
  }
  const u = (d - bend) / run;
  const a = X(sending.x) + dir * r;
  const b = X(far.x) - dir * r;
  return new THREE.Vector3(a + (b - a) * u, centre, z);
}

/** How dark the glass tube's shadow is, next to a solid one's (0..1). */
const TUBE_SHADOW = 0.15;
/** The glass tube's layer: the camera draws it, but only the faint sun casts its shadow. */
const GLASS_LAYER = 1;
/** Empty: only marks the main sun's shadow camera as having layers of its own (see sun). */
const SOLID_SHADOW_LAYER = 2;

/** The freight tube: the kit's glass pipe at this scale (its bore clears a crate wiggling through it). */
const TUBE = 1.3;
/**
 * The kit's pipe bend, in its own units: its centre line turns through a quarter circle of this radius, and its mouth
 * is this far along from its origin. Turned up on end, its mouth opens BEND.radius + 0.5 above the floor (x TUBE).
 */
const BEND = { radius: 1.4, mouth: -0.4 };
/** The tube's straight run, floor px: between where the elbows level out. */
const TUBE_SPAN = [TUBE_LINE.mouths.factory.x + BEND.radius * TUBE * S, TUBE_LINE.mouths.warehouse.x - BEND.radius * TUBE * S];
/** A crate rises into the tube over this many px: it wiggles and turns over only once it is in the straight run. */
const TUBE_EASE = 90;
/** How rarely a crate flips end over end in the tube, and how rarely one that doesn't does a barrel roll. */
const TUBE_RIDE = { flip: 0.12, roll: 0.1 };
/** Rocks and craters on the ground, and the gap they keep round platforms and belts (px). */
const WILDS = {
  /** Rocks per million px² of ground, and how far past the world's edges they go (px): out past every corner of the view. */
  density: 42,
  beyond: 1000,
  clear: 16,
  /** What turns up, by weight: mostly plain rocks, glowing ore about one in ten, now and then a crater, meteor or bones. */
  mix: { rocks: 8, rocksSmall: 8, rocksTall: 4, rocksOre: 1, rocksSmallOre: 1, rocksTallOre: 1, crater: 2, craterLarge: 1, meteorHalf: 1, alienBones: 1 } satisfies Partial<Record<SpaceName, number>>,
};
/** How deep a platform's slab is, world units: the ground lies this far below the floor. */
const SLAB = 0.4;
/**
 * Posts under the belts: this thick, a pair every `every` tiles along a belt, `spread` either side of its middle; a
 * junction's housing stands on one this far in from each corner.
 */
const SUPPORT = { width: 0.12, every: 4, spread: 0.32, inset: 0.15 };
/** Floor tiles are laid in steel plates PLATE tiles square, every other one a touch darker. */
const PLATE = 2;
const PLATE_SHADE = 0.95;
/** Platforms with a wall along their far edge, which carries their title. */
export const WALLED: Area[] = ['intake', 'working', 'storage'];
/**
 * The back walls: the kit's wall pieces (3 tall; as modelled a block from 0.5 to 1.5 off the origin, its face at 0.5)
 * turned round to face the platform and lowered to this height, their face this far onto the platform. Titles go on
 * the face this tall (px), centred this high, clear of the corner post.
 */
const WALL = { height: 0.7, origin: 0.7, face: 0.5, label: 26, labelY: 1.0, inset: 50 };
/** The tallest anything stands (world units), for fitting the sun's shadow box. */
const SHADOW_TOP = 6;
/** Junction housings: the kit's small machine at this scale. */
const HUT = 1.0;
/**
 * A doorway in a housing's side wall, as modelled: faces centred below the roof, between the posts and in the wall (its
 * inner face is at 0.5); the plinth's top; the wall's edge beside each post, and the post's front.
 */
const DOOR = { top: 0.99, half: 0.45, wall: 0.48, plinth: 0.26, jamb: 0.5, post: 0.6 };
/** Crates are drawn a little under their 32px footprint, the width of a belt. */
const CRATE_SCALE = 0.85;
/** A click this close (overlay px) to a crate picks it, so crates on the move are easy to catch. */
const PICK_RADIUS = 22;

export { WAREHOUSE_X };
