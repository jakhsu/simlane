/**
 * Taps or swipes on this checkout's simulator, then says whether the screen changed. Agents read
 * a lost touch into commands that never sent one, so this checks the arguments and the result.
 */
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { shot } from "./capture.ts";
import { bootedSimulator, currentLane } from "./lanes.ts";
import { sleep } from "./process.ts";
import { serveSim, serveSimJson } from "./serve-sim.ts";

// The clock and battery live here; they change on their own.
const STATUS_BAR_BOTTOM = 54;
const SWIPE_STEPS = 12;
const MAX_LINES = 15;

export type Frame = { x: number; y: number; w: number; h: number };
export type AxNode = {
  ref: string;
  role?: string;
  label?: string;
  /** The React Native testID, when the view has one. */
  id?: string;
  value?: string;
  frame?: Frame;
};
export type Snapshot = { screen: { width: number; height: number }; nodes: AxNode[] };
export type Diff = {
  added: AxNode[];
  removed: Array<{ ref: string; label?: string }>;
  changed: Array<{ ref: string; label?: string; fields: Record<string, [unknown, unknown]> }>;
};
export type Touch =
  | { kind: "tap"; ref: string }
  | { kind: "tap"; x: number; y: number }
  | { kind: "swipe"; from: [number, number]; to: [number, number]; ms: number };

export class UsageError extends Error {}

function point(raw: string | undefined, name: string): number {
  const value = Number(raw);
  if (raw === undefined || raw.trim() === "" || !Number.isFinite(value))
    throw new UsageError(`${name} must be a number of points, got ${JSON.stringify(raw ?? "")}.`);
  return value;
}

export function parseTouch(argv: readonly string[]): Touch {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: { ms: { type: "string" } },
    allowPositionals: true,
  });
  // zsh does not split an unquoted "$p", so "0.5 0.5" arrives as one argument.
  const [kind, ...rest] = positionals.flatMap((value) => value.trim().split(/\s+/));
  if (kind === "tap") {
    if (rest.length === 1 && /^@e\d+$/.test(rest[0]!)) return { kind, ref: rest[0]! };
    if (rest.length !== 2) throw new UsageError("tap takes <x> <y> or one @eN ref.");
    return { kind, x: point(rest[0], "x"), y: point(rest[1], "y") };
  }
  if (kind === "swipe") {
    if (rest.length !== 4) throw new UsageError("swipe takes <x1> <y1> <x2> <y2>.");
    const [x1, y1, x2, y2] = rest.map((value, index) => point(value, `coordinate ${index + 1}`));
    const ms = values.ms === undefined ? 200 : point(values.ms, "--ms");
    if (ms < SWIPE_STEPS) throw new UsageError(`--ms must be at least ${SWIPE_STEPS}.`);
    return { kind, from: [x1!, y1!], to: [x2!, y2!], ms };
  }
  throw new UsageError(kind ? `Unknown action ${kind}.` : "Give an action: tap or swipe.");
}

/** Points to serve-sim's 0..1 ratios. Rejects points off the screen and ratios passed as points. */
export function toRatio(x: number, y: number, screen: Snapshot["screen"]): [number, number] {
  const { width, height } = screen;
  if (x < 0 || y < 0 || x > width || y > height)
    throw new UsageError(
      `(${x}, ${y}) is off the ${width}x${height} point screen. Use points from \`serve-sim ax --refs\`, not screenshot pixels.`,
    );
  if (x <= 1 && y <= 1)
    throw new UsageError(
      `(${x}, ${y}) looks like a 0..1 ratio. Pass points on the ${width}x${height} screen.`,
    );
  return [x / width, y / height];
}

export function swipeSteps(touch: Extract<Touch, { kind: "swipe" }>, screen: Snapshot["screen"]) {
  const [x1, y1] = toRatio(...touch.from, screen);
  const [x2, y2] = toRatio(...touch.to, screen);
  const delayMs = Math.round(touch.ms / SWIPE_STEPS);
  const moves = Array.from({ length: SWIPE_STEPS }, (_, index) => {
    const t = (index + 1) / SWIPE_STEPS;
    return { type: "move", x: x1 + (x2 - x1) * t, y: y1 + (y2 - y1) * t, delayMs };
  });
  return [{ type: "begin", x: x1, y: y1 }, ...moves, { type: "end", x: x2, y: y2, delayMs }];
}

/** The diff without status bar entries. `before` gives the frames that `changed` and `removed` lack. */
export function screenChanges(diff: Diff, before: Snapshot): string[] {
  const frames = new Map(before.nodes.map((node) => [node.ref, node.frame]));
  const inStatusBar = (frame: Frame | undefined) =>
    frame !== undefined && frame.y + frame.h <= STATUS_BAR_BOTTOM;
  const name = (entry: { ref: string; label?: string; role?: string }) =>
    `${entry.role ? `${entry.role} ` : ""}"${entry.label ?? ""}"`;
  return [
    ...diff.added.filter((node) => !inStatusBar(node.frame)).map((node) => `+ ${name(node)}`),
    ...diff.removed
      .filter((node) => !inStatusBar(frames.get(node.ref)))
      .map((node) => `- ${name(node)}`),
    ...diff.changed
      .filter((node) => !inStatusBar(frames.get(node.ref)))
      .map((node) => `~ ${name(node)} ${Object.keys(node.fields).join(", ")}`),
  ];
}

/** One short line per element, without the status bar: the raw JSON costs an agent far more. */
export function describeScreen({ screen, nodes }: Snapshot): string[] {
  const shown = nodes.filter(({ frame }) => !frame || frame.y + frame.h > STATUS_BAR_BOTTOM);
  return [
    `${screen.width}x${screen.height} points; each line: ref role "label" =value #testID x,y (centre)`,
    ...shown.map(({ ref, role, label, value, id, frame }) =>
      [
        ref,
        role,
        label && JSON.stringify(label),
        value && `=${value}`,
        id && `#${id}`,
        frame && `${Math.round(frame.x + frame.w / 2)},${Math.round(frame.y + frame.h / 2)}`,
      ]
        .filter(Boolean)
        .join(" "),
    ),
  ];
}

export async function ax(json: boolean) {
  const { udid } = bootedSimulator(await currentLane());
  const snapshot = serveSimJson<Snapshot>(["ax", "--refs", "-d", udid]);
  console.log(json ? JSON.stringify(snapshot) : describeScreen(snapshot).join("\n"));
}

/** The size in points of a Watch screen, from a screenshot: a PNG's header holds its pixels. */
export function watchScreen(png: Buffer): Snapshot["screen"] {
  return { width: png.readUInt32BE(16) / 2, height: png.readUInt32BE(20) / 2 };
}

/** watchOS gives serve-sim no accessibility tree, so the result is a screenshot to look at. */
async function touchWatch(action: Touch): Promise<number> {
  if ("ref" in action) throw new UsageError("The Watch has no @eN refs. Tap by coordinates.");
  const { udid } = bootedSimulator(await currentLane(), true);
  const screen = watchScreen(readFileSync(await shot(undefined, true)));
  const sent =
    action.kind === "swipe"
      ? serveSim(["gesture", JSON.stringify(swipeSteps(action, screen)), "-d", udid])
      : serveSim(["tap", ...toRatio(action.x, action.y, screen).map(String), "-d", udid]);
  if (!sent.ok) throw new Error(`serve-sim did not send the ${action.kind}.\n${sent.output}`);
  await sleep(1500);
  console.log(
    `Sent on the ${screen.width}x${screen.height} point Watch screen. Whether it changed is ` +
      `unknown; look at ${await shot(undefined, true)}`,
  );
  return 0;
}

export async function touch(argv: readonly string[], watch = false): Promise<number> {
  const action = parseTouch(argv);
  if (watch) return touchWatch(action);
  const { udid } = bootedSimulator(await currentLane());
  // `serve-sim settle` diffs against this snapshot.
  const before = serveSimJson<Snapshot>(["ax", "--refs", "-d", udid]);

  let sent;
  if (action.kind === "swipe") {
    sent = serveSim(["gesture", JSON.stringify(swipeSteps(action, before.screen)), "-d", udid]);
  } else if ("ref" in action) {
    sent = serveSim(["tap", action.ref, "-d", udid]);
  } else {
    const [x, y] = toRatio(action.x, action.y, before.screen);
    sent = serveSim(["tap", String(x), String(y), "-d", udid]);
  }
  if (!sent.ok) throw new Error(`serve-sim did not send the ${action.kind}.\n${sent.output}`);

  if (before.nodes.length === 0) {
    console.log(
      "Sent. The accessibility tree is empty, so whether the screen changed is unknown; take a screenshot.",
    );
    return 0;
  }
  const { diff } = serveSimJson<{ diff: Diff }>(["settle", "-d", udid]);
  const changes = screenChanges(diff, before);
  if (changes.length === 0) {
    console.log(
      `Sent, but the screen did not change. The ${action.kind} missed, or its target has no accessibility change; take a screenshot before you send it again.`,
    );
    return 2;
  }
  const more = changes.length > MAX_LINES ? [`… and ${changes.length - MAX_LINES} more`] : [];
  console.log(`Sent. The screen changed:\n${[...changes.slice(0, MAX_LINES), ...more].join("\n")}`);
  return 0;
}
