import { describe, expect, test } from "bun:test";
import { describeScreen, parseTouch, screenChanges, swipeSteps, toRatio, watchScreen, type Snapshot } from "../src/touch.ts";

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

test("the clock is not a change", () => {
  const before: Snapshot = {
    screen,
    nodes: [
      { ref: "@e1", label: "9:41", frame: { x: 0, y: 10, w: 40, h: 20 } },
      { ref: "@e2", label: "Save", frame: { x: 0, y: 300, w: 40, h: 20 } },
    ],
  };
  const changed = [
    { ref: "@e1", label: "9:42", fields: { label: ["9:41", "9:42"] as [string, string] } },
    { ref: "@e2", label: "Saved", fields: { label: ["Save", "Saved"] as [string, string] } },
  ];
  expect(screenChanges({ added: [], removed: [], changed }, before)).toEqual(['~ "Saved" label']);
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
