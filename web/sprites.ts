/**
 * The Tiny Factory tile sheet (Kenney, CC0: assets/tiny-factory/License.txt): 16px pixel-art tiles, drawn at twice
 * their size with smoothing off. Loaded once before the first frame; painters draw tiles by their index in the sheet.
 */

/** Source tile size, and the size every tile is drawn at. */
export const TILE = 16;
export const PX = 2;
export const T = TILE * PX;
const COLUMNS = 12;

const SHEET = new URL('./assets/tiny-factory/tiles.png', import.meta.url);

let sheet: CanvasImageSource | undefined;

/** Loads the sheet with the page's (or the snapshot tool's) image loader. */
export async function loadSprites(load: (src: URL) => Promise<CanvasImageSource>): Promise<void> {
  sheet = await load(SHEET);
}

/** Tile indexes in the sheet, by what they show. */
export const TILES = {
  sand: 0,
  sandChecker: 1,
  sandStripes: 2,
  ground: 3,
  groundRocks: [9, 10, 11, 21, 32, 33, 35],
  beltUp: { start: 28, middle: 16, end: 4 },
  beltRight: { start: 25, middle: 26, end: 27 },
  beltRightOrange: { start: 61, middle: 62, end: 63 },
  beltUpOrange: { start: 64, middle: 52, end: 52 },
  beltPiece: 24,
  box: 73,
  boxStackTop: 85,
  boxSmall: 97,
  rack: 72,
  wall: [44, 45, 46, 47],
  wallLocker: [57, 58, 59],
  hatch: [30, 31, 42, 43],
  pit: [7, 8, 19, 20],
  machine: { red: [75, 76, 77], yellow: [87, 88, 89], green: [99, 100, 101], blue: [111, 112, 113] },
  hub: 74,
  hubBlue: 86,
  pipeTop: 68,
  pipeH: [105, 106, 107],
  pipeClampH: 103,
  pipeClampV: 95,
  pipeBand: 102,
  valve: 90,
  pump: 94,
  rail: 116,
  chain: 115,
  hook: 127,
  claw: 128,
  magnet: 130,
  siren: 129,
  cart: 98,
  forklift: 110,
  worker: 120,
  bench: [54, 55, 56],
  shelf: [72, 84],
  toolbox: 123,
  barrel: 126,
  crateSign: 124,
  cog: 114,
  barrier: [117, 118, 119],
  hazard: 131,
} as const;

/**
 * Draws tile `index` with its top-left at (x, y), `w`×`h` px (a tile by default). With `rotate` (quarter turns,
 * clockwise) the tile turns about its centre.
 */
export function tile(ctx: CanvasRenderingContext2D, index: number, x: number, y: number, w = T, h = T, rotate = 0): void {
  if (!sheet) return;
  const sx = (index % COLUMNS) * TILE;
  const sy = Math.floor(index / COLUMNS) * TILE;
  const smooth = ctx.imageSmoothingEnabled;
  ctx.imageSmoothingEnabled = false;
  if (rotate % 4) {
    ctx.save();
    ctx.translate(x + w / 2, y + h / 2);
    ctx.rotate((rotate * Math.PI) / 2);
    const [rw, rh] = rotate % 2 ? [h, w] : [w, h];
    ctx.drawImage(sheet, sx, sy, TILE, TILE, -rw / 2, -rh / 2, rw, rh);
    ctx.restore();
  } else {
    ctx.drawImage(sheet, sx, sy, TILE, TILE, x, y, w, h);
  }
  ctx.imageSmoothingEnabled = smooth;
}

/** Draws a tile centred on (cx, cy). */
export function tileAt(ctx: CanvasRenderingContext2D, index: number, cx: number, cy: number, size = T, rotate = 0): void {
  tile(ctx, index, Math.round(cx - size / 2), Math.round(cy - size / 2), size, size, rotate);
}

/** Fills a rectangle with a tile repeated on the tile grid (aligned to the page, so neighbouring fills line up). */
export function fillTiles(ctx: CanvasRenderingContext2D, index: number | readonly number[], x: number, y: number, w: number, h: number, pick?: (col: number, row: number) => number): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  const c0 = Math.floor(x / T);
  const r0 = Math.floor(y / T);
  for (let r = r0; r * T < y + h; r++) {
    for (let c = c0; c * T < x + w; c++) {
      const i = typeof index === 'number' ? index : index[(pick ? pick(c, r) : c + r) % index.length];
      tile(ctx, i, c * T, r * T);
    }
  }
  ctx.restore();
}
