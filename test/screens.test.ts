import { afterAll, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { planScreens, statesForChangedFiles, type ScreensConfig } from "../src/screens.ts";
import { buildSheetHtml } from "../src/screens-sheet.ts";
import { lane } from "../src/session.ts";

const config: ScreensConfig = {
  states: {
    home: { description: "First tab", sources: ["app/index.tsx", "components/"] },
    settings: { description: "Settings tab", sources: ["app/settings.tsx", "components/Row"] },
    alert: { description: "An alert", sources: ["features/alert/"] },
  },
  languages: { en: "English", ja: "日本語" },
  groups: { tabs: ["settings", "home"] },
  drawnIn: "apps/mobile",
  notDrawn: [/^features\/list\.ts$/],
  open: () => {},
};

describe("planning", () => {
  const names = (wanted: { states?: string; languages?: string }) =>
    planScreens(config, wanted).map(({ filename }) => filename);

  test("defaults to every state in every language", () => {
    expect(names({})).toHaveLength(6);
  });

  test("keeps the asked order, and knows groups", () => {
    expect(names({ states: "settings,home", languages: "ja" })).toEqual([
      "settings-ja.png",
      "home-ja.png",
    ]);
    expect(names({ states: "tabs", languages: "en" })).toEqual(["settings-en.png", "home-en.png"]);
  });

  test("rejects unknown and repeated names", () => {
    expect(() => names({ states: "checkout" })).toThrow("checkout");
    expect(() => names({ states: "home,home" })).toThrow("repeated");
    expect(() => names({ languages: "xx" })).toThrow("xx");
  });
});

describe("states for changed files", () => {
  const states = (...files: string[]) => statesForChangedFiles(config, files);

  test("picks the states that draw a file", () => {
    expect(states("apps/mobile/components/Row.tsx").states).toEqual(["home", "settings"]);
    expect(states("apps/mobile/features/alert/copy.ts").states).toEqual(["alert"]);
  });

  test("ignores tests, listed files and files outside the app", () => {
    const { states: none } = states(
      "apps/mobile/app/index.test.tsx",
      "apps/mobile/features/list.ts",
      "apps/api/index.ts",
    );
    expect(none).toEqual([]);
  });

  test("captures every state for a file that no state lists", () => {
    const { states: all, unmatched } = states("apps/mobile/lib/i18n.ts");
    expect(all).toEqual(["home", "settings", "alert"]);
    expect(unmatched).toEqual(["lib/i18n.ts"]);
  });
});

test("the sheet escapes text, and shows notes and failures", () => {
  const html = buildSheetHtml("app", {
    createdAt: "2026-12-12T00:00:00.000Z",
    device: "iPhone <17>",
    commit: "main abc1234",
    options: { home: "tw" },
    states: { home: "First tab" },
    languages: { en: "English", ja: "日本語" },
    results: [
      { state: "home", language: "en", filename: "home-en.png", notes: ['"<b>" is cut off'] },
      { state: "home", language: "ja", filename: "home-ja.png", error: "Timed out <b>" },
    ],
  });
  expect(html).toContain('alt="home · en · iPhone &lt;17&gt;"');
  expect(html).toContain("&quot;&lt;b&gt;&quot; is cut off");
  expect(html).toContain("1 not captured");
  expect(html).toContain("Timed out &lt;b&gt;");
  expect(html).not.toContain('src="home-ja.png"');
});

const folders: string[] = [];
afterAll(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const CONFIG = `
const { TEST_FAIL } = process.env;
export default {
  name: "fixture",
  app: { root: ".", bundleId: "com.example.app" },
  screens: async () => ({
    states: { home: { description: "First tab" }, alert: { description: "An alert" } },
    languages: { en: "English", ja: "日本語" },
    options: { theme: { description: "Colours", default: "light" } },
    open(app, { state, language, fresh, options }) {
      app.simctl("openurl", app.udid, [state, language, fresh, options.theme].join("/"));
      if (state === TEST_FAIL) throw new Error("It did not open");
    },
    check: (app, { state }) => (state === "alert" ? ["cut off"] : []),
    close: (app, { state }) => state !== "alert",
    finish: (app) => void app.simctl("openurl", app.udid, "reset"),
  }),
};
`;

/** Answers like simctl. `TEST_OVERLAY` of the first screenshots show React Native's error screen. */
const XCRUN = `#!/usr/bin/env bun
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
const root = process.env.TEST_ROOT;
const args = process.argv.slice(3);
appendFileSync(root + "/calls", args.join(" ") + "\\n");
if (args[0] === "list") {
  const type = "com.apple.CoreSimulator.SimDeviceType.iPhone-17";
  const own = { udid: "OWN", name: process.env.TEST_NAME, state: process.env.TEST_STATE, deviceTypeIdentifier: type };
  const other = { udid: "OTHER", name: "Fixture other", state: "Booted" };
  console.log(JSON.stringify({ devices: { "com.apple.CoreSimulator.SimRuntime.iOS-27-2": [other, own] } }));
}
if (args[0] === "io") {
  const count = existsSync(root + "/shots") ? Number(readFileSync(root + "/shots", "utf8")) : 0;
  writeFileSync(root + "/shots", String(count + 1));
  const covered = count < Number(process.env.TEST_OVERLAY);
  const width = 400, height = 800, stride = width * 3 + 1;
  const raw = Buffer.alloc(height * stride);
  if (covered) for (let y = 0; y < 100; y++) for (let x = 0; x < width; x++) raw.set([243, 83, 105], y * stride + 1 + x * 3);
  const chunk = (type, body) => {
    const size = Buffer.alloc(4);
    size.writeUInt32BE(body.length);
    return Buffer.concat([size, Buffer.from(type, "latin1"), body, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  writeFileSync(args[3], Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0)),
  ]));
}
`;

function capture(
  args: string[],
  env: Record<string, string> = {},
  prepare?: (output: string) => void,
  command = (output: string) => ["screens", "--output", output, "--settle", "0.01"],
) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "simlane-screens-")));
  folders.push(root);
  const [project, bin, output] = [join(root, "project"), join(root, "bin"), join(root, "output")];
  mkdirSync(project);
  mkdirSync(bin);
  writeFileSync(join(project, "simlane.config.ts"), CONFIG);
  writeFileSync(join(bin, "xcrun"), XCRUN);
  chmodSync(join(bin, "xcrun"), 0o755);
  prepare?.(output);
  const cli = resolve(import.meta.dir, "../src/cli.ts");
  const child = Bun.spawnSync(
    [process.execPath, cli, ...command(output), ...args],
    {
      cwd: project,
      env: {
        ...process.env,
        PATH: `${bin}:${process.env.PATH}`,
        SIMLANE_HOME: join(root, "cache"),
        TEST_ROOT: root,
        TEST_NAME: lane("fixture", project).simulator,
        TEST_STATE: "Booted",
        TEST_OVERLAY: "0",
        ...env,
      },
    },
  );
  const read = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : "");
  const calls = read(join(root, "calls")).trim().split("\n").filter(Boolean);
  return {
    exitCode: child.exitCode,
    stderr: child.stderr.toString(),
    calls,
    links: calls.filter((call) => call.startsWith("openurl")).map((call) => call.split(" ")[2]),
    stops: calls.filter((call) => call.startsWith("terminate")).length,
    files: existsSync(output) ? readdirSync(output).sort() : [],
    manifest: read(join(output, "manifest.json")),
  };
}

describe.skipIf(process.platform !== "darwin")("simlane screens", () => {
  test("goes language by language, saves by state, and puts the app back", () => {
    const result = capture(["--theme", "dark"]);
    expect(result.exitCode).toBe(0);
    // `close` returned false after the alert, so the next screen starts a new app.
    expect(result.links).toEqual([
      "home/en/true/dark",
      "alert/en/false/dark",
      "home/ja/true/dark",
      "alert/ja/false/dark",
      "reset",
    ]);
    expect(result.stops).toBe(2);
    expect(result.files).toEqual([
      ".simlane-screens.json",
      "alert-en.png",
      "alert-ja.png",
      "home-en.png",
      "home-ja.png",
      "index.html",
      "manifest.json",
    ]);
    const { device, options, results } = JSON.parse(result.manifest);
    expect({ device, options }).toEqual({
      device: "iPhone 17 · iOS 27.2",
      options: { theme: "dark" },
    });
    expect(results.map((entry: { filename: string }) => entry.filename)).toEqual([
      "home-en.png",
      "home-ja.png",
      "alert-en.png",
      "alert-ja.png",
    ]);
    expect(results[2].notes).toEqual(["cut off"]);
    expect(result.calls.at(-1)).toBe("status_bar OWN clear");
    expect(result.calls.some((call) => call.includes("OTHER"))).toBe(false);
  });

  test("keeps the other screens when one fails", () => {
    const result = capture(["--languages", "ja"], { TEST_FAIL: "home" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("It did not open");
    expect(result.files).toContain("alert-ja.png");
    expect(result.files).not.toContain("home-ja.png");
    expect(result.calls.at(-1)).toBe("status_bar OWN clear");
  });

  test("restarts the app when an error screen covers it", () => {
    const result = capture(["--states", "home", "--languages", "ja"], { TEST_OVERLAY: "1" });
    expect(result.exitCode).toBe(0);
    expect(result.links).toEqual(["home/ja/true/light", "home/ja/true/light", "reset"]);
    expect(result.stops).toBe(1);
  });

  test("fails a screen that stays covered", () => {
    const args = ["--states", "home", "--languages", "ja"];
    const result = capture(args, { TEST_OVERLAY: "99" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("in 3 tries");
    expect(result.files).not.toContain("home-ja.png");
  });

  test("never replaces a folder it did not make", () => {
    const result = capture([], {}, (output) => {
      mkdirSync(output);
      writeFileSync(join(output, "notes.txt"), "keep me");
    });
    expect(result.exitCode).toBe(1);
    expect(result.files).toEqual(["notes.txt"]);
    expect(result.links).toEqual([]);
  });

  test("replaces its last run, and keeps what was saved by hand", () => {
    const result = capture(["--states", "home", "--languages", "ja"], {}, (output) => {
      mkdirSync(output);
      const results = [{ state: "old", language: "en", filename: "old-en.png" }];
      writeFileSync(join(output, ".simlane-screens.json"), '{"kind":"screens"}');
      writeFileSync(join(output, "manifest.json"), JSON.stringify({ results }));
      for (const file of ["old-en.png", "dev.png", "clip.mp4"])
        writeFileSync(join(output, file), file);
    });
    expect(result.exitCode).toBe(0);
    expect(result.files).toEqual([
      ".simlane-screens.json",
      "clip.mp4",
      "dev.png",
      "home-ja.png",
      "index.html",
      "manifest.json",
    ]);
  });

  test("captures into a folder that has only images taken by hand", () => {
    const result = capture(["--states", "home", "--languages", "ja"], {}, (output) => {
      mkdirSync(output);
      writeFileSync(join(output, "dev.png"), "keep me");
    });
    expect(result.exitCode).toBe(0);
    expect(result.files).toContain("dev.png");
    expect(result.files).toContain("home-ja.png");
  });

  test("never replaces an image taken by hand", () => {
    const result = capture([], {}, (output) => {
      mkdirSync(output);
      writeFileSync(join(output, "Home-ja.png"), "keep me");
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Rename or remove it");
    expect(result.files).toEqual(["Home-ja.png"]);
    expect(result.links).toEqual([]);
  });

  test("asks for `simlane up` when the simulator is not booted", () => {
    const result = capture([], { TEST_STATE: "Shutdown" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("simlane up");
    expect(result.links).toEqual([]);
  });

  test("`shot` saves next to captured images, and does not replace one", () => {
    const shot = (name: string) =>
      capture(
        [],
        {},
        (output) => {
          mkdirSync(output);
          const results = [{ state: "home", language: "en", filename: "home-en.png" }];
          writeFileSync(join(output, "manifest.json"), JSON.stringify({ results }));
        },
        (output) => ["shot", join(output, name)],
      );
    expect(shot("dev.png").files).toEqual(["dev.png", "manifest.json"]);
    const refused = shot("home-en.png");
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain("Use another name");
    expect(refused.files).toEqual(["manifest.json"]);
  });

  test("a dry run touches nothing", () => {
    expect(capture(["--dry-run"]).calls).toEqual([]);
  });
});
