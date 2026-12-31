/**
 * `simlane screens --compare <before> <after>`: puts two `--output` folders side by side and lists
 * the elements whose size or position changed, in points.
 */
import { copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import {
  emptyOutput,
  escapeHtml,
  readSheet,
  type LayoutNode,
  type ScreenResult,
  type ScreenSheet,
} from "./screens-sheet.ts";
import type { Snapshot } from "./touch.ts";

type Frame = LayoutNode["frame"];

// The accessibility tree reads the real status bar, not the one the capture draws,
// so its clock would differ between two runs. It ends above every app element.
const STATUS_BAR_BOTTOM = 54;

/** The elements a comparison can name. */
export function layoutOf(snapshot: Snapshot): LayoutNode[] {
  return snapshot.nodes.flatMap(({ role, label, id, frame }) =>
    frame && (label !== undefined || id !== undefined)
      ? [
          {
            ...(role ? { role } : {}),
            ...(label !== undefined ? { label } : {}),
            ...(id ? { id } : {}),
            frame,
          },
        ]
      : [],
  );
}

export type LayoutChange = { name: string; before?: Frame; after?: Frame };

export type ScreenComparison = {
  state: string;
  language: ScreenResult["language"];
  before?: ScreenResult;
  after?: ScreenResult;
  /** The two PNGs have the same bytes. */
  samePixels: boolean;
  /** Missing when either run was taken without `--layout`. */
  changes?: LayoutChange[];
};

/**
 * Elements by label, or testID, in order, so two "Next" buttons stay apart. The role is left
 * out: the same button can read as a button in one run and a plain element in the next.
 */
function byName(nodes: readonly LayoutNode[]) {
  const named = new Map<string, Frame>();
  for (const node of nodes) {
    const text = node.label ?? node.id;
    if (text === undefined || node.frame.y + node.frame.h <= STATUS_BAR_BOTTOM) continue;
    const name = `"${text}"`;
    let key = name;
    for (let count = 2; named.has(key); count += 1) key = `${name} #${count}`;
    named.set(key, node.frame);
  }
  return named;
}

// The accessibility tree rounds frames to whole points.
const sameFrame = (a: Frame, b: Frame) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/** Elements that moved, changed size, appeared or went away. Unnamed elements are left out. */
export function layoutChanges(
  before: readonly LayoutNode[],
  after: readonly LayoutNode[],
): LayoutChange[] {
  const old = byName(before);
  const next = byName(after);
  const changes: LayoutChange[] = [];
  for (const [name, frame] of next) {
    const previous = old.get(name);
    if (!previous) changes.push({ name, after: frame });
    else if (!sameFrame(previous, frame)) changes.push({ name, before: previous, after: frame });
  }
  for (const [name, frame] of old) if (!next.has(name)) changes.push({ name, before: frame });
  return changes;
}

const signed = (value: number) => (value > 0 ? `+${value}` : String(value));

export function describeChange({ name, before, after }: LayoutChange) {
  if (!before && after)
    return `${name} appeared: ${after.w}×${after.h} pt at ${after.x},${after.y}`;
  if (before && !after) return `${name} went away (was ${before.w}×${before.h} pt)`;
  if (!before || !after) return name;
  const parts: string[] = [];
  if (before.w !== after.w || before.h !== after.h)
    parts.push(
      `${before.w}×${before.h} → ${after.w}×${after.h} pt (${signed(after.w - before.w)}×${signed(after.h - before.h)})`,
    );
  if (before.x !== after.x || before.y !== after.y)
    parts.push(
      `moved ${before.x},${before.y} → ${after.x},${after.y} (${signed(after.x - before.x)},${signed(after.y - before.y)})`,
    );
  return `${name}: ${parts.join(", ")}`;
}

/** Pairs the two runs' screens by state and language, in the after run's order. */
export function compareSheets(
  before: ScreenSheet,
  after: ScreenSheet,
  samePixels: (before: ScreenResult, after: ScreenResult) => boolean,
): ScreenComparison[] {
  const key = (result: ScreenResult) => `${result.state} ${result.language}`;
  const old = new Map(before.results.map((result) => [key(result), result]));
  const pairs = after.results.map((result) => [old.get(key(result)), result] as const);
  const afterKeys = new Set(after.results.map(key));
  const onlyBefore = before.results.filter((result) => !afterKeys.has(key(result)));
  return [...pairs, ...onlyBefore.map((result) => [result, undefined] as const)].map(
    ([previous, next]) => {
      const usable = (result: ScreenResult | undefined) =>
        result && result.error === undefined ? result : undefined;
      const a = usable(previous);
      const b = usable(next);
      const base = (next ?? previous)!;
      return {
        state: base.state,
        language: base.language,
        before: previous,
        after: next,
        samePixels: a !== undefined && b !== undefined && samePixels(a, b),
        ...(a?.layout && b?.layout ? { changes: layoutChanges(a.layout, b.layout) } : {}),
      };
    },
  );
}

function side(result: ScreenResult | undefined, folder: string, title: string) {
  if (!result)
    return `<figure class="missing"><figcaption>${title}: not captured</figcaption></figure>`;
  if (result.error !== undefined)
    return `<figure class="missing"><figcaption>${title}: failed, ${escapeHtml(result.error)}</figcaption></figure>`;
  const file = `${folder}/${encodeURIComponent(result.filename)}`;
  return `<figure><a href="${file}"><img loading="lazy" src="${file}" alt="${title}"></a><figcaption>${title}</figcaption></figure>`;
}

function verdict(comparison: ScreenComparison) {
  if (comparison.samePixels) return `<p class="same">Same pixels.</p>`;
  if (!comparison.changes)
    return `<p class="unknown">Element sizes not compared: capture both runs with <code>--layout</code>.</p>`;
  if (comparison.changes.length === 0)
    return `<p class="unknown">Pixels differ, but no named element moved or changed size.</p>`;
  const items = comparison.changes.map(
    (change) => `<li>${escapeHtml(describeChange(change))}</li>`,
  );
  return `<ul class="changes">${items.join("")}</ul>`;
}

export function buildCompareHtml(
  before: ScreenSheet,
  after: ScreenSheet,
  comparisons: readonly ScreenComparison[],
) {
  const rows = comparisons
    .map(
      (comparison) => `<section${comparison.samePixels ? ' class="same"' : ""}>
<h2>${escapeHtml(comparison.state)} · ${escapeHtml(comparison.language)} <span>${escapeHtml(after.languages[comparison.language] ?? before.languages[comparison.language] ?? "")}</span></h2>
<div class="pair">${side(comparison.before, "before", "Before")}${side(comparison.after, "after", "After")}<div class="notes">${verdict(comparison)}</div></div>
</section>`,
    )
    .join("\n");
  const changed = comparisons.filter((comparison) => !comparison.samePixels).length;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Screens compared</title>
<style>
:root { color-scheme: light dark; --muted: #6b7280; --line: #d1d5db; }
body { margin: 0; padding: 16px; font: 14px/1.45 -apple-system, BlinkMacSystemFont, sans-serif; }
header p { color: var(--muted); margin: 4px 0; }
label { display: inline-block; margin: 8px 0 16px; }
section { border-top: 1px solid var(--line); padding: 12px 0; }
h2 { font-size: 15px; margin: 0 0 8px; }
h2 span { color: var(--muted); font-weight: normal; }
.pair { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.2fr); gap: 12px; align-items: start; }
figure { margin: 0; }
img { width: 100%; height: auto; border: 1px solid var(--line); border-radius: 8px; }
figcaption { color: var(--muted); margin-top: 4px; }
.missing { border: 1px dashed var(--line); border-radius: 8px; padding: 12px; }
.changes { margin: 0; padding-left: 18px; }
.changes li { margin-bottom: 6px; font-variant-numeric: tabular-nums; }
.same, .unknown { color: var(--muted); margin: 0; }
body.changed-only section.same { display: none; }
@media (max-width: 700px) { .pair { grid-template-columns: 1fr 1fr; } .notes { grid-column: 1 / -1; } }
</style>
</head>
<body>
<header>
<h1>Screens compared</h1>
<p>Before: ${escapeHtml(before.commit)} · ${escapeHtml(before.device)} · ${escapeHtml(before.createdAt)}</p>
<p>After: ${escapeHtml(after.commit)} · ${escapeHtml(after.device)} · ${escapeHtml(after.createdAt)}</p>
<p>${changed} of ${comparisons.length} screens differ. Sizes are in points, from the accessibility tree.</p>
</header>
<label><input type="checkbox" id="changed-only"> Only screens that differ</label>
${rows}
<script>
document.getElementById("changed-only").addEventListener("change", (event) => {
  document.body.classList.toggle("changed-only", event.target.checked);
});
</script>
</body>
</html>
`;
}

/** Writes the sheet and copies of both runs' PNGs, so a later capture cannot change it. */
export async function compareScreens(options: { before: string; after: string; output: string }) {
  const beforeFolder = resolve(options.before);
  const afterFolder = resolve(options.after);
  const output = resolve(options.output);
  const [before, after] = await Promise.all([readSheet(beforeFolder), readSheet(afterFolder)]);
  const png = async (folder: string, result: ScreenResult) =>
    readFile(join(folder, result.filename));
  const pixels = new Map<string, boolean>();
  for (const result of after.results) {
    const previous = before.results.find(
      (entry) => entry.state === result.state && entry.language === result.language,
    );
    if (!previous || previous.error !== undefined || result.error !== undefined) continue;
    const [a, b] = await Promise.all([png(beforeFolder, previous), png(afterFolder, result)]);
    pixels.set(result.filename, a.equals(b));
  }
  const comparisons = compareSheets(before, after, (_, next) => pixels.get(next.filename) === true);

  await emptyOutput(output, "compare");
  await mkdir(join(output, "before"), { recursive: true });
  await mkdir(join(output, "after"), { recursive: true });
  for (const comparison of comparisons) {
    for (const [result, folder, target] of [
      [comparison.before, beforeFolder, "before"],
      [comparison.after, afterFolder, "after"],
    ] as const) {
      if (result && result.error === undefined)
        await copyFile(join(folder, result.filename), join(output, target, result.filename));
    }
  }
  await writeFile(join(output, "index.html"), buildCompareHtml(before, after, comparisons));
  return { comparisons, sheet: join(output, "index.html") };
}

/** The lines the command prints: each screen that differs, with its changed elements. */
export function compareSummary(comparisons: readonly ScreenComparison[]) {
  const lines: string[] = [];
  for (const comparison of comparisons) {
    if (comparison.samePixels) continue;
    lines.push(`${comparison.state} · ${comparison.language}`);
    const captured = (result: ScreenResult | undefined) => result && result.error === undefined;
    if (!captured(comparison.before) || !captured(comparison.after))
      lines.push("  not captured in both runs");
    else if (!comparison.changes)
      lines.push("  pixels differ; capture both runs with --layout for sizes");
    else if (comparison.changes.length === 0)
      lines.push("  pixels differ; no named element changed");
    else for (const change of comparison.changes) lines.push(`  ${describeChange(change)}`);
  }
  const same = comparisons.filter((comparison) => comparison.samePixels).length;
  lines.push(`${comparisons.length - same} of ${comparisons.length} screens differ.`);
  return lines;
}
