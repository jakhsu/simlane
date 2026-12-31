import { describe, expect, test } from "bun:test";
import { deflateSync } from "node:zlib";
import { decodePngTop, devOverlayInPng, findDevOverlay, type TopRows } from "../src/dev-overlay.ts";

type Rgb = [number, number, number];
const BLUE: Rgb = [0x25, 0x84, 0xe8];
const DISCONNECTED: Rgb = [0x10, 0x65, 0xaf];
const REDBOX: Rgb = [243, 83, 105];
const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];

// iPhone 17 at 3x.
const WIDTH = 1206;
const HEIGHT = 2622;

type Rect = { x?: number; y: number; width?: number; height: number; color: Rgb };

function screen(rects: Rect[], width = WIDTH, height = HEIGHT, background: Rgb = WHITE): TopRows {
  const rows = Math.ceil(height * 0.25);
  const data = new Uint8Array(rows * width * 4);
  const paint = (at: number, color: Rgb) => {
    data[at] = color[0];
    data[at + 1] = color[1];
    data[at + 2] = color[2];
    data[at + 3] = 255;
  };
  for (let i = 0; i < rows * width; i++) paint(i * 4, background);
  for (const rect of rects)
    for (let y = rect.y; y < Math.min(rows, rect.y + rect.height); y++)
      for (let x = rect.x ?? 0; x < (rect.x ?? 0) + (rect.width ?? width); x++)
        paint((y * width + x) * 4, rect.color);
  return { width, height, rows, data };
}

function chunk(type: string, body: Uint8Array) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  const typed = Buffer.concat([Buffer.from(type, "latin1"), body]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(Bun.hash.crc32(typed));
  return Buffer.concat([head, typed, crc]);
}

function png(
  width: number,
  height: number,
  pixel: (x: number, y: number) => Rgb,
  options: { alpha?: boolean; bits?: 8 | 16; filter?: 0 | 1 | 2 | 3 | 4; colorType?: number } = {},
) {
  const { alpha = false, bits = 8, filter = 0 } = options;
  const sample = bits / 8;
  const pixelBytes = (alpha ? 4 : 3) * sample;
  const stride = width * pixelBytes;
  const raw = Buffer.alloc(height * (stride + 1));
  let previous = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const line = new Uint8Array(stride);
    for (let x = 0; x < width; x++) {
      const channels = alpha ? [...pixel(x, y), 255] : pixel(x, y);
      channels.forEach((value, index) => {
        line[x * pixelBytes + index * sample] = value;
      });
    }
    raw[y * (stride + 1)] = filter;
    for (let x = 0; x < stride; x++) {
      const left = x >= pixelBytes ? line[x - pixelBytes]! : 0;
      const up = previous[x]!;
      const upLeft = x >= pixelBytes ? previous[x - pixelBytes]! : 0;
      const p = left + up - upLeft;
      const paeth =
        Math.abs(p - left) <= Math.abs(p - up) && Math.abs(p - left) <= Math.abs(p - upLeft)
          ? left
          : Math.abs(p - up) <= Math.abs(p - upLeft)
            ? up
            : upLeft;
      const predicted = [0, left, up, (left + up) >> 1, paeth][filter]!;
      raw[y * (stride + 1) + 1 + x] = (line[x]! - predicted) & 0xff;
    }
    previous = line;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = bits;
  header[9] = options.colorType ?? (alpha ? 6 : 2);
  const data = deflateSync(raw);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    // Two IDAT chunks, as a large screenshot has.
    chunk("IDAT", data.subarray(0, 10)),
    chunk("IDAT", data.subarray(10)),
    chunk("IEND", new Uint8Array()),
  ]);
}

describe("findDevOverlay", () => {
  test("finds nothing on an ordinary screen", () => {
    expect(findDevOverlay(screen([]))).toBeUndefined();
    expect(findDevOverlay(screen([], WIDTH, HEIGHT, BLACK))).toBeUndefined();
  });

  test("finds the Refreshing banner over the status bar", () => {
    const banner = screen([
      { y: 0, height: 279, color: BLUE },
      // The Dynamic Island and the clock.
      { x: 414, y: 42, width: 378, height: 111, color: BLACK },
      { x: 150, y: 60, width: 160, height: 60, color: WHITE },
      // "Refreshing..."
      { x: 480, y: 215, width: 246, height: 36, color: WHITE },
    ]);
    expect(findDevOverlay(banner)).toBe("refresh-banner");
  });

  test("finds the banner when it sits under the status bar", () => {
    expect(findDevOverlay(screen([{ y: 186, height: 93, color: BLUE }]))).toBe("refresh-banner");
  });

  test("finds the banner on a 2x screen", () => {
    expect(findDevOverlay(screen([{ y: 0, height: 62, color: BLUE }], 750, 1334))).toBe(
      "refresh-banner",
    );
  });

  test("finds the banner when its colour is a few levels off", () => {
    expect(findDevOverlay(screen([{ y: 0, height: 100, color: [0x2b, 0x80, 0xe2] }]))).toBe(
      "refresh-banner",
    );
  });

  test("finds the Fast Refresh disconnected banner", () => {
    expect(findDevOverlay(screen([{ y: 0, height: 300, color: DISCONNECTED }]))).toBe(
      "refresh-banner",
    );
  });

  test("finds a full-screen error", () => {
    expect(
      findDevOverlay(screen([{ y: 0, height: 400, color: REDBOX }], WIDTH, HEIGHT, [51, 51, 51])),
    ).toBe("error-screen");
  });

  test("ignores a blue button that is not full width", () => {
    expect(
      findDevOverlay(screen([{ x: 100, y: 300, width: 700, height: 150, color: BLUE }])),
    ).toBeUndefined();
  });

  test("ignores a thin blue line", () => {
    expect(findDevOverlay(screen([{ y: 200, height: 12, color: BLUE }]))).toBeUndefined();
  });

  test("ignores another blue", () => {
    expect(findDevOverlay(screen([{ y: 0, height: 300, color: [0, 122, 255] }]))).toBeUndefined();
  });

  test("ignores a band below the top quarter", () => {
    expect(devOverlayInPng(png(1000, 400, (_x, y) => (y >= 200 ? BLUE : WHITE)))).toBeUndefined();
  });
});

describe("decodePngTop", () => {
  const gradient = (x: number, y: number): Rgb => [(x * 7) & 255, (y * 13) & 255, (x + y) & 255];

  for (const filter of [0, 1, 2, 3, 4] as const)
    test(`decodes filter ${filter}`, () => {
      const top = decodePngTop(png(9, 8, gradient, { filter, alpha: filter % 2 === 0 }), 0.5);
      expect([top.width, top.height, top.rows]).toEqual([9, 8, 4]);
      for (let y = 0; y < 4; y++)
        for (let x = 0; x < 9; x++)
          expect([...top.data.subarray((y * 9 + x) * 4, (y * 9 + x) * 4 + 4)]).toEqual([
            ...gradient(x, y),
            255,
          ]);
    });

  test("decodes 16 bits a sample", () => {
    const top = decodePngTop(png(5, 4, gradient, { bits: 16, alpha: true, filter: 4 }), 1);
    expect([...top.data.subarray((3 * 5 + 4) * 4, (3 * 5 + 4) * 4 + 4)]).toEqual([
      ...gradient(4, 3),
      255,
    ]);
  });

  test("rejects what it cannot read", () => {
    expect(() => decodePngTop(new Uint8Array(40))).toThrow("Not a PNG");
    expect(() => decodePngTop(png(4, 4, gradient, { colorType: 3 }))).toThrow("Unsupported PNG");
  });
});

describe("devOverlayInPng", () => {
  test("reads the banner from a PNG", () => {
    const banner = png(1206, 800, (_x, y) => (y < 279 ? BLUE : WHITE), { alpha: true, filter: 4 });
    expect(devOverlayInPng(banner)).toBe("refresh-banner");
    expect(devOverlayInPng(png(1206, 800, () => WHITE))).toBeUndefined();
  });
});
