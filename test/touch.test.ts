import { describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { attempt } from "../src/process.ts";
import {
  asReader,
  describeChanges,
  describeScreen,
  parseTouch,
  pointOf,
  screenChanges,
  settledScreen,
  swipeSteps,
  toRatio,
  watchScreen,
  type AxNode,
  type Snapshot,
} from "../src/touch.ts";
import { toReading, type RawScreen } from "../src/reader.ts";
import { assignRefs } from "../src/refs.ts";

const screen = { width: 400, height: 800 };

describe("arguments", () => {
  test("reads points, refs, and a pair that zsh passed as one argument", () => {
    expect(parseTouch(["tap", "10", "20"])).toEqual({ kind: "tap", x: 10, y: 20 });
    expect(parseTouch(["tap", "10 20"])).toEqual({ kind: "tap", x: 10, y: 20 });
    expect(parseTouch(["tap", "@e4"])).toEqual({ kind: "tap", ref: "@e4" });
  });

  test("rejects what would be sent to the wrong place", () => {
    expect(() => parseTouch(["tap", "10"])).toThrow("tap takes");
    expect(() => toRatio(0.5, 0.5, screen)).toThrow("ratio");
    expect(() => toRatio(1000, 20, screen)).toThrow("off the 400x800");
    expect(toRatio(200, 200, screen)).toEqual([0.5, 0.25]);
  });

  test("a swipe begins and ends where it was told to", () => {
    const steps = swipeSteps({ kind: "swipe", from: [200, 600], to: [200, 200], ms: 240 }, screen);
    expect(steps[0]).toMatchObject({ type: "begin", x: 0.5, y: 0.75 });
    expect(steps.at(-1)).toMatchObject({ type: "end", x: 0.5, y: 0.25 });
  });
});

const node = (ref: string, label: string, y = 300): AxNode => ({
  ref,
  role: "button",
  label,
  frame: { x: 0, y, w: 40, h: 20 },
});
const shows = (...nodes: AxNode[]): Snapshot => ({ screen, nodes });

test("the clock is not a change", () => {
  const before = shows(node("@e1", "9:41", 10), node("@e2", "Save"));
  const after = shows(node("@e1", "9:42", 10), node("@e2", "Saved"));
  expect(describeChanges(screenChanges(before, after))).toEqual([
    '+ @e2 button "Saved" 20,310',
    'Gone: "Save"',
  ]);
});

test("new refs alone are not a change", () => {
  const before = shows(node("@e1", "Home", 700), node("@e2", "Open"));
  const after = shows(node("@e8", "Home", 700), node("@e9", "Open"));
  expect(screenChanges(before, after)).toEqual({ added: [], removed: [] });
});

describe("refs", () => {
  const numbered = (...nodes: AxNode[]) => assignRefs({ next: 1, nodes: [] }, nodes);
  const refs = (last: ReturnType<typeof numbered>, ...nodes: AxNode[]) =>
    assignRefs(last, nodes).nodes.map(({ ref }) => ref);

  test("stay with what stays, also when it moves, and are never used again", () => {
    const last = numbered(node("", "Home", 700), node("", "Open"));
    expect(refs(last, node("", "Home", 650), node("", "Close"))).toEqual(["@e1", "@e3"]);
  });

  test("are not guessed between elements with one name", () => {
    const last = numbered(node("", "Delete", 300), node("", "Delete", 400));
    expect(refs(last, node("", "Delete", 400))).toEqual(["@e2"]);
    expect(refs(last, node("", "Delete", 350))).toEqual(["@e3"]);
  });
});

describe("the reader's answer", () => {
  const raw = { frame: [0, 300, 40, 20], point: [20, 310] } as const;
  const read = (...nodes: object[]) =>
    toReading({ screen, nodes: nodes.map((one) => ({ ...raw, ...one })) } as unknown as RawScreen);

  test("leaves out what is covered, but still sees it move", () => {
    const { all, reachable } = read({ label: "Under", covered: true }, { label: "Over" });
    expect(all.nodes.map(({ label }) => label)).toEqual(["Under", "Over"]);
    expect(reachable.nodes.map(({ label }) => label)).toEqual(["Over"]);
  });

  test("has the same words as serve-sim's", () => {
    expect(asReader({ ref: "", role: "tab", label: "Home", value: "1" })).toEqual({
      ...{ ref: "", role: "tab", label: "Home", state: "selected" },
    });
    expect(asReader({ ref: "", role: "tab", label: "Home", value: "0" })).not.toHaveProperty("value");
  });

  test("names roles and states", () => {
    const lines = describeScreen(
      read(
        { type: 9, label: "Home", traits: String((1n << 28n) | 9n) },
        { type: 9, label: "Buy", traits: String((1n << 33n) | 257n) },
        { type: 49, placeholder: "Number", value: "12" },
        { label: "Scan", point: [5, 302] },
        { type: 9, frame: [0, 0, 400, 800] },
      ).reachable,
    );
    expect(lines.slice(1)).toEqual([
      'tab "Home" (selected) 20,310',
      'button "Buy" (disabled) 20,310',
      'text field "Number" =12 20,310',
      'element "Scan" 5,302',
    ]);
  });
});

test("one of two equal elements can go", () => {
  const row = node("@e1", "Row");
  expect(screenChanges(shows(row, { ...row, ref: "@e2" }), shows(row)).removed).toHaveLength(1);
});

test("a ref is tapped at the centre of its part on the screen", () => {
  expect(pointOf("@e1", shows(node("@e1", "Last row", 790)))).toEqual([20, 795]);
  expect(() => pointOf("@e9", shows(node("@e1", "Open")))).toThrow("not on the screen");
});

describe("waiting after a touch", () => {
  const before = shows(node("@e1", "Open"));
  /** Each read takes `cost` ms and sees the last screen that began by then. */
  function play(cost: number, ...timeline: Array<[number, Snapshot]>) {
    let now = 0;
    let reads = 0;
    const read = async () => {
      reads += 1;
      const seen = timeline.findLast(([at]) => at <= now)?.[1] ?? before;
      now += cost;
      return seen;
    };
    const clock = { now: () => now, sleep: async (ms: number) => void (now += ms) };
    return settledScreen(before, read, clock).then((result) => ({ ...result, now, reads }));
  }

  test("ends at the second equal read", async () => {
    const result = await play(700, [0, shows(node("@e2", "Done"))]);
    expect(result).toMatchObject({ settled: true, reads: 2, now: 1400 });
  });

  test("does not stop inside a transition", async () => {
    const end = shows(node("@e2", "Done", 100));
    const result = await play(50, [0, shows(node("@e2", "Done", 400))], [200, shows(node("@e2", "Done", 200))], [400, end]);
    expect(result.settled).toBe(true);
    expect(result.screen).toBe(end);
  });

  test("gives a slow app time before it calls a touch missed", async () => {
    const late = await play(50, [900, shows(node("@e2", "Done"))]);
    expect(late.screen.nodes[0]?.label).toBe("Done");
    const missed = await play(50);
    expect(missed.screen).toBe(before);
    expect(missed.now).toBeGreaterThanOrEqual(1200);
  });

  test("gives up on a screen that never rests", async () => {
    let y = 100;
    let now = 0;
    const result = await settledScreen(before, async () => shows(node("@e1", "Open", (y += 1))), {
      now: () => now,
      sleep: async (ms) => void (now += ms),
    });
    expect(result.settled).toBe(false);
    expect(now).toBeLessThan(5000);
  });
});

test("lists the screen in one short line per element, without the status bar", () => {
  const lines = describeScreen({
    screen,
    nodes: [
      { ref: "@e1", label: "9:41", frame: { x: 0, y: 10, w: 40, h: 20 } },
      { ref: "@e2", role: "switch", label: "Sound", value: "1", id: "sound", frame: { x: 0, y: 300, w: 40, h: 20 } },
    ],
  });
  expect(lines.slice(1)).toEqual(['@e2 switch "Sound" =1 #sound 20,310']);
});

test("reads the Watch screen's points from a screenshot", () => {
  const png = Buffer.alloc(24);
  png.writeUInt32BE(416, 16);
  png.writeUInt32BE(496, 20);
  expect(watchScreen(png)).toEqual({ width: 208, height: 248 });
});

test("the program in the simulator compiles without warnings", () => {
  const folder = join(import.meta.dir, "../src/reader");
  const sources = readdirSync(folder).filter((name) => name.endsWith(".m"));
  const { output } = attempt([
    ...["xcrun", "--sdk", "iphonesimulator", "clang", "-fsyntax-only", "-Wall", "-Wextra"],
    ...["-mios-simulator-version-min=15.0", "-fobjc-arc", ...sources.map((name) => join(folder, name))],
  ]);
  expect(output).toBe("");
});
