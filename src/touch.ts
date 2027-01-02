/**
 * Taps or swipes on this checkout's simulator, then says whether the screen changed. Agents read
 * a lost touch into commands that never sent one, so this checks the arguments and the result.
 */
import { parseArgs } from "node:util";
import { readFileSync } from "node:fs";
import { shot } from "./capture.ts";
import { bootedSimulator, currentLane, type Current } from "./lanes.ts";
import { sleep } from "./process.ts";
import { readWithReader } from "./reader.ts";
import { withRefs } from "./refs.ts";
import { readScreen, serveSim, serveSimJson } from "./serve-sim.ts";
import { markUsed, recordEvent } from "./session.ts";

// The clock and battery live here; they change on their own.
const STATUS_BAR_BOTTOM = 54;
const SWIPE_STEPS = 12;
const MAX_GONE = 8;
/** How long the screen must stay the same: two equal reads can both fall before a transition. */
const STILL_MS = 250;
const READ_EVERY_MS = 50;
/** How long a tap may take to show its first effect before it counts as missed. */
const MISSED_AFTER_MS = 1200;
const SETTLE_TIMEOUT_MS = 4000;

export type Frame = { x: number; y: number; w: number; h: number };
export type AxNode = {
  ref: string;
  role?: string;
  label?: string;
  /** The React Native testID, when the view has one. */
  id?: string;
  value?: string;
  /** "selected", "disabled" or both. */
  state?: string;
  frame?: Frame;
  /** Where a tap reaches it, which is not the centre when something covers that. */
  point?: [number, number];
};
export type Snapshot = { screen: { width: number; height: number }; nodes: AxNode[] };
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

const inStatusBar = (frame: Frame | undefined) =>
  frame !== undefined && frame.y + frame.h <= STATUS_BAR_BOTTOM;

/** What an element shows, without its ref. */
function content({ role, label, value, state, id, frame }: AxNode): string {
  const box = frame && [frame.x, frame.y, frame.w, frame.h].map(Math.round);
  return JSON.stringify([role, label, value, state, id, box]);
}

export type Changes = { added: AxNode[]; removed: AxNode[] };

/** What differs between two reads, without the status bar. */
export function screenChanges(before: Snapshot, after: Snapshot): Changes {
  const old = new Map<string, AxNode[]>();
  for (const node of before.nodes) {
    if (inStatusBar(node.frame)) continue;
    const key = content(node);
    old.set(key, [...(old.get(key) ?? []), node]);
  }
  const added: AxNode[] = [];
  for (const node of after.nodes) {
    if (inStatusBar(node.frame)) continue;
    if (!old.get(content(node))?.shift()) added.push(node);
  }
  return { added, removed: [...old.values()].flat() };
}

const isSame = ({ added, removed }: Changes) => added.length + removed.length === 0;

/** What an agent needs for its next tap: an element that is not listed kept its ref. */
export function describeChanges({ added, removed }: Changes): string[] {
  const names = [...new Set(removed.map(({ label }) => label).filter(Boolean))];
  const stays = new Set(added.map(({ label }) => label));
  const gone = names.filter((name) => !stays.has(name));
  const more = gone.length > MAX_GONE ? `, … ${gone.length - MAX_GONE} more` : "";
  return [
    ...added.map((node) => `+ ${describeNode(node)}`),
    ...(gone.length > 0
      ? [`Gone: ${gone.slice(0, MAX_GONE).map((name) => JSON.stringify(name)).join(", ")}${more}`]
      : []),
  ];
}

function describeNode({ ref, role, label, value, state, id, frame, point }: AxNode): string {
  const [x, y] = point ?? (frame ? [frame.x + frame.w / 2, frame.y + frame.h / 2] : []);
  return [
    ref,
    role,
    label && JSON.stringify(label),
    value && `=${value}`,
    state && `(${state})`,
    id && `#${id}`,
    x !== undefined && y !== undefined && `${Math.round(x)},${Math.round(y)}`,
  ]
    .filter(Boolean)
    .join(" ");
}

/** One short line per element, without the status bar: the raw JSON costs an agent far more. */
export function describeScreen({ screen, nodes }: Snapshot): string[] {
  return [
    `${screen.width}x${screen.height} points; each line: ref role "label" =value (state) #testID x,y`,
    ...nodes.filter(({ frame }) => !inStatusBar(frame)).map(describeNode),
  ];
}

/** Where to tap `ref`. serve-sim gives no point; then it is the centre of the part on the screen. */
export function pointOf(ref: string, { nodes, screen }: Snapshot): [number, number] {
  const { frame, point } = nodes.find((node) => node.ref === ref) ?? {};
  if (point) return point;
  if (!frame) throw new UsageError(`${ref} is not on the screen now. Run \`simlane ax\` for new refs.`);
  const middle = (start: number, size: number, limit: number) =>
    (Math.max(0, start) + Math.min(limit, start + size)) / 2;
  return [middle(frame.x, frame.w, screen.width), middle(frame.y, frame.h, screen.height)];
}

/**
 * Reads the screen until it differs from `before` and has been still for a moment. serve-sim's own
 * `settle` first waits for the pixels to stop, which a looping animation never does.
 */
export async function settledScreen(
  before: Snapshot,
  read: () => Promise<Snapshot>,
  clock = { now: () => performance.now(), sleep: sleep as (ms: number) => Promise<unknown> },
): Promise<{ screen: Snapshot; settled: boolean }> {
  const started = clock.now();
  let still: { screen: Snapshot; since: number } | undefined;
  for (;;) {
    const readAt = clock.now();
    const screen = await read();
    if (!still || !isSame(screenChanges(still.screen, screen))) still = { screen, since: readAt };
    const elapsed = clock.now() - started;
    const changed = !isSame(screenChanges(before, screen));
    if (readAt - still.since >= STILL_MS && (changed || elapsed >= MISSED_AFTER_MS)) {
      return { screen, settled: true };
    }
    if (elapsed >= SETTLE_TIMEOUT_MS) return { screen, settled: false };
    await clock.sleep(Math.max(0, READ_EVERY_MS - (clock.now() - readAt)));
  }
}

/** serve-sim's element in the reader's words, so that a switch between them shows fewer changes. */
export function asReader(node: AxNode): AxNode {
  if (node.role === "GenericElement") return { ...node, role: "element" };
  if (node.role !== "tab") return node;
  const { value, ...tab } = node;
  return value === "1" ? { ...tab, state: "selected" } : tab;
}

type Look = { glance: Snapshot; reachable: () => Promise<Snapshot> };

/**
 * Reads this lane's screen. An answer also proves that the simulator is booted, without the 150 ms
 * that `simctl list` takes. serve-sim reads what the reader cannot, such as a web page, and then
 * the rest of this command too: the two describe some elements differently.
 */
async function openScreen(current: Current) {
  const { serveSim: helped, serveSimUrl } = current.state;
  const { directory } = current.lane;
  const udid = helped ?? bootedSimulator(current).udid;

  const slowly = async (): Promise<Snapshot> => {
    const quick = serveSimUrl && helped && (await readScreen<Snapshot>(serveSimUrl, helped).catch(() => undefined));
    if (quick) return quick;
    return serveSimJson<Snapshot>(["ax", "--refs", "-d", bootedSimulator(current).udid]);
  };
  let useReader = !process.env.SIMLANE_NO_READER;
  const look = async (verify: boolean): Promise<Look> => {
    if (useReader) {
      try {
        const { all, reachable } = await readWithReader(udid, verify);
        const verified = async () =>
          verify ? reachable : (await look(true)).reachable();
        return { glance: all, reachable: verified };
      } catch (error) {
        useReader = false;
        recordEvent({ event: "reader-fallback", lane: current.lane.id, reason: String(error) });
      }
    }
    const read = await slowly();
    const screen = { ...read, nodes: read.nodes.map(asReader) };
    return { glance: screen, reachable: async () => screen };
  };

  const first = await look(true);
  markUsed(directory);
  return { udid, first, look };
}

export async function ax(json: boolean) {
  const current = await currentLane();
  const { first } = await openScreen(current);
  const snapshot = withRefs(current.lane.directory, await first.reachable());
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
  const current = await currentLane();
  const { udid, first, look } = await openScreen(current);
  const before = withRefs(current.lane.directory, await first.reachable());

  let sent;
  if (action.kind === "swipe") {
    sent = serveSim(["gesture", JSON.stringify(swipeSteps(action, before.screen)), "-d", udid]);
  } else {
    // By point also for a ref: serve-sim would read the whole screen again to find it.
    const [x, y] = "ref" in action ? pointOf(action.ref, before) : [action.x, action.y];
    sent = serveSim(["tap", ...toRatio(x, y, before.screen).map(String), "-d", udid]);
  }
  if (!sent.ok) throw new Error(`serve-sim did not send the ${action.kind}.\n${sent.output}`);

  if (before.nodes.length === 0) {
    console.log(
      "Sent. The accessibility tree is empty, so whether the screen changed is unknown; take a screenshot.",
    );
    return 0;
  }
  let last = first;
  const { settled } = await settledScreen(first.glance, async () => (last = await look(false)).glance);
  const after = withRefs(current.lane.directory, await last.reachable());
  const changes = screenChanges(before, after);
  if (isSame(changes)) {
    console.log(
      `Sent, but the screen did not change. The ${action.kind} missed, or its target has no accessibility change; take a screenshot before you send it again.`,
    );
    return 2;
  }
  const title = settled ? "Sent. The screen changed:" : "Sent. The screen is still changing:";
  console.log([title, ...describeChanges(changes)].join("\n"));
  return 0;
}
