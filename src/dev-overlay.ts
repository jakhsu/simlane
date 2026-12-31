import { inflateSync } from "node:zlib";

/** The top rows of an image, 4 bytes (RGBA) a pixel. */
export type TopRows = { width: number; height: number; rows: number; data: Uint8Array };

export type DevOverlay = "refresh-banner" | "error-screen";

type Rgb = readonly [number, number, number];

// React Native's DevLoadingView.js: `refresh` ("Refreshing...") and `error`
// ("Fast Refresh disconnected"). Both are the same in light and dark mode.
const BANNER_COLORS: readonly Rgb[] = [
  [0x25, 0x84, 0xe8],
  [0x10, 0x65, 0xaf],
];
// The header of LogBox's full-screen error and of the native redbox (RCTRedBox2Controller).
const ERROR_COLORS: readonly Rgb[] = [[243, 83, 105]];

// The simulator's screenshot is colour-managed, so a colour can be a few levels off.
const TOLERANCE = 10;
// Both overlays start in the top of the screen. The banner ends under the status bar.
const SEARCH_FRACTION = 0.25;
// The clock, the Dynamic Island and the banner's own text interrupt the colour.
const ROW_FRACTION = 0.7;
// The banner has 8 points of padding and a 12 point label under the status bar.
const MIN_HEIGHT_POINTS = 12;

const PNG_SIGNATURE = "89504e470d0a1a0a";

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * Decodes the first rows of a PNG. Reads only what `simctl io screenshot` writes: RGB or
 * RGBA, 8 or 16 bits, not interlaced. Throws on anything else.
 */
export function decodePngTop(png: Uint8Array, fraction = SEARCH_FRACTION): TopRows {
  const bytes = Buffer.from(png.buffer, png.byteOffset, png.byteLength);
  if (bytes.length < 33 || bytes.subarray(0, 8).toString("hex") !== PNG_SIGNATURE)
    throw new Error("Not a PNG.");
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const compressed: Buffer[] = [];
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      bitDepth = body[8]!;
      colorType = body[9]!;
      if (body[12] !== 0) throw new Error("Interlaced PNGs are not supported.");
    } else if (type === "IDAT") compressed.push(body);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  if (width === 0 || height === 0) throw new Error("The PNG has no size.");
  if ((colorType !== 2 && colorType !== 6) || (bitDepth !== 8 && bitDepth !== 16))
    throw new Error(`Unsupported PNG: colour type ${colorType}, ${bitDepth} bits.`);

  const sampleBytes = bitDepth / 8;
  const pixelBytes = (colorType === 6 ? 4 : 3) * sampleBytes;
  const stride = width * pixelBytes;
  const rows = Math.max(1, Math.min(height, Math.ceil(height * fraction)));
  const raw = inflateSync(Buffer.concat(compressed));
  if (raw.length < rows * (stride + 1)) throw new Error("The PNG data is too short.");

  const data = new Uint8Array(rows * width * 4);
  let previous = new Uint8Array(stride);
  let line = new Uint8Array(stride);
  for (let y = 0; y < rows; y++) {
    const start = y * (stride + 1);
    const filter = raw[start]!;
    for (let x = 0; x < stride; x++) {
      const value = raw[start + 1 + x]!;
      const left = x >= pixelBytes ? line[x - pixelBytes]! : 0;
      const up = previous[x]!;
      const upLeft = x >= pixelBytes ? previous[x - pixelBytes]! : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = up;
      else if (filter === 3) predicted = (left + up) >> 1;
      else if (filter === 4) predicted = paeth(left, up, upLeft);
      else if (filter !== 0) throw new Error(`Unknown PNG filter ${filter}.`);
      line[x] = (value + predicted) & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const from = x * pixelBytes;
      const to = (y * width + x) * 4;
      // A 16-bit sample is big-endian, so its first byte is the 8-bit value.
      data[to] = line[from]!;
      data[to + 1] = line[from + sampleBytes]!;
      data[to + 2] = line[from + 2 * sampleBytes]!;
      data[to + 3] = colorType === 6 ? line[from + 3 * sampleBytes]! : 255;
    }
    [previous, line] = [line, previous];
  }
  return { width, height, rows, data };
}

function near(data: Uint8Array, at: number, colors: readonly Rgb[]) {
  for (const [r, g, b] of colors)
    if (
      Math.abs(data[at]! - r) <= TOLERANCE &&
      Math.abs(data[at + 1]! - g) <= TOLERANCE &&
      Math.abs(data[at + 2]! - b) <= TOLERANCE
    )
      return true;
  return false;
}

/** The tallest run of rows that are mostly one of `colors`, in pixels. */
function tallestBand(image: TopRows, colors: readonly Rgb[]) {
  const needed = Math.ceil(image.width * ROW_FRACTION);
  let tallest = 0;
  let run = 0;
  for (let y = 0; y < image.rows; y++) {
    let matching = 0;
    const rowStart = y * image.width * 4;
    for (let x = 0; x < image.width; x++)
      if (near(image.data, rowStart + x * 4, colors)) matching++;
    run = matching >= needed ? run + 1 : 0;
    if (run > tallest) tallest = run;
  }
  return tallest;
}

/**
 * What React Native drew over the app in development, if anything: the "Refreshing..."
 * banner, or a full-screen error. It reads a full-width band of the overlay's own colour
 * near the top, so a screen of ours with such a band there would also match.
 */
export function findDevOverlay(image: TopRows): DevOverlay | undefined {
  // Simulator screenshots are 2x or 3x; an iPhone is at most 440 points wide.
  const scale = image.width > 900 ? 3 : 2;
  const minRows = MIN_HEIGHT_POINTS * scale;
  if (tallestBand(image, ERROR_COLORS) >= minRows) return "error-screen";
  if (tallestBand(image, BANNER_COLORS) >= minRows) return "refresh-banner";
  return undefined;
}

export function devOverlayInPng(png: Uint8Array) {
  return findDevOverlay(decodePngTop(png));
}

export function describeDevOverlay(overlay: DevOverlay) {
  return overlay === "refresh-banner"
    ? 'React Native\'s blue dev banner ("Refreshing...") covers the screen'
    : "The app shows a React Native error screen (redbox)";
}
