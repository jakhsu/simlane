import { existsSync, lstatSync, readFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Frame } from "./touch.ts";

export type LayoutNode = {
  role?: string;
  label?: string;
  /** The React Native testID. */
  id?: string;
  frame: Frame;
};

export type ScreenResult = {
  state: string;
  language: string;
  filename: string;
  /** Pixel size of the PNG. Missing when the capture failed. */
  size?: { width: number; height: number };
  error?: string;
  /** What the config's `check` found on this screen. */
  notes?: string[];
  /** Accessibility elements in points, with `--layout`, for `--compare`. */
  layout?: LayoutNode[];
};

/** `manifest.json` in an output folder. */
export type ScreenSheet = {
  createdAt: string;
  device: string;
  commit: string;
  /** Full hash of HEAD, when the checkout had no uncommitted changes. */
  commitSha?: string;
  options: Record<string, string>;
  /** State to description, for the captured states. */
  states: Record<string, string>;
  /** Language code to name, for the captured languages. */
  languages: Record<string, string>;
  results: ScreenResult[];
};

const MARKER = ".simlane-screens.json";

/** Makes an empty folder, and replaces an old one only when simlane made it. */
export async function emptyOutput(path: string, kind: "screens" | "compare") {
  if (existsSync(path)) {
    let made: string | undefined;
    try {
      made = (JSON.parse(readFileSync(join(path, MARKER), "utf8")) as { kind?: string }).kind;
    } catch {
      // No marker: somebody else's folder.
    }
    if (made !== kind || lstatSync(path).isSymbolicLink()) {
      throw new Error(`Refusing to replace ${path}: simlane did not make it. Remove it yourself.`);
    }
    await rm(path, { recursive: true });
  }
  await mkdir(path, { recursive: true });
  await writeFile(join(path, MARKER), `${JSON.stringify({ kind })}\n`);
}

export async function readSheet(folder: string): Promise<ScreenSheet> {
  let sheet: Partial<ScreenSheet>;
  try {
    sheet = JSON.parse(await readFile(join(folder, "manifest.json"), "utf8")) as ScreenSheet;
  } catch {
    throw new Error(
      `${folder} has no manifest.json. Capture into it with \`simlane screens --output ${folder}\`.`,
    );
  }
  if (!sheet.states || !sheet.languages || !sheet.options) {
    throw new Error(`${folder} is not from this version of simlane. Capture it again.`);
  }
  return sheet as ScreenSheet;
}

export function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function card(result: ScreenResult, sheet: ScreenSheet) {
  const name = sheet.languages[result.language] ?? "";
  const pixels = result.size ? ` · ${result.size.width}×${result.size.height}` : "";
  const caption = `<figcaption><b>${escapeHtml(result.state)}</b> · ${escapeHtml(result.language)} <span>${escapeHtml(name)}</span><br><span>${escapeHtml(sheet.device)}${pixels}</span></figcaption>`;
  const open = `<figure data-language="${escapeHtml(result.language)}">`;
  if (result.error !== undefined)
    return `${open}<div class="missing">Not captured<br>${escapeHtml(result.error)}</div>${caption}</figure>`;
  const file = encodeURIComponent(result.filename);
  const alt = escapeHtml(`${result.state} · ${result.language} · ${sheet.device}`);
  const notes = (result.notes ?? []).map((note) => `<li>${escapeHtml(note)}</li>`).join("");
  return `${open}<a href="${file}"><img loading="lazy" src="${file}" alt="${alt}"></a>${caption}${notes && `<ul class="notes">${notes}</ul>`}</figure>`;
}

export function buildSheetHtml(project: string, sheet: ScreenSheet) {
  const failed = sheet.results.filter((result) => result.error !== undefined).length;
  const noted = sheet.results.filter((result) => result.notes?.length).length;
  const button = (language: string, label: string) =>
    `<button type="button" data-language="${escapeHtml(language)}" aria-pressed="${language === "all"}">${escapeHtml(label)}</button>`;
  const buttons = [
    button("all", "All"),
    ...Object.entries(sheet.languages).map(([code, name]) => button(code, name)),
  ];
  const sections = Object.entries(sheet.states).map(([state, description]) => {
    const cards = sheet.results
      .filter((result) => result.state === state)
      .map((result) => card(result, sheet));
    return `<section><h2>${escapeHtml(state)} <span>${escapeHtml(description)}</span></h2><div class="grid">\n${cards.join("\n")}\n</div></section>`;
  });
  const facts = [
    sheet.device,
    ...Object.entries(sheet.options).map(([name, value]) => `${name} ${value}`),
    sheet.commit,
    sheet.createdAt,
    `${sheet.results.length} screens`,
  ].map(escapeHtml);
  if (failed > 0) facts.push(`<b>${failed} not captured</b>`);
  if (noted > 0) facts.push(`<b>${noted} with notes</b>`);
  const title = `${escapeHtml(project)} screens`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
  body { margin: 0; padding: 24px; background: #2b2d31; color: #e8e8ea; font: 14px/1.4 -apple-system, sans-serif; }
  h1 { margin: 0 0 4px; font-size: 20px; }
  h2 { margin: 32px 0 12px; font-size: 16px; }
  h2 span, figcaption span, .meta { color: #a4a7ae; font-weight: 400; }
  .meta b, .notes, .missing { color: #ff8b8b; }
  .grid { display: flex; flex-wrap: wrap; gap: 16px; }
  figure { margin: 0; width: 240px; }
  img, .missing { display: block; width: 240px; border-radius: 12px; background: #1b1c1f; }
  .missing { box-sizing: border-box; aspect-ratio: 9 / 19.5; padding: 16px; overflow-wrap: anywhere; }
  figcaption, .notes { margin-top: 6px; font-size: 12px; }
  .notes { margin-bottom: 0; padding-left: 16px; overflow-wrap: anywhere; }
  nav { margin-top: 16px; display: flex; flex-wrap: wrap; gap: 8px; }
  nav button { border: 1px solid #4a4d55; border-radius: 999px; padding: 4px 12px; background: none; color: inherit; font: inherit; cursor: pointer; }
  nav button[aria-pressed="true"] { background: #e8e8ea; color: #2b2d31; }
</style>
</head>
<body>
<h1>${title}</h1>
<div class="meta">${facts.join(" · ")}</div>
<nav>${buttons.join("")}</nav>
${sections.join("\n")}
<script>
  for (const button of document.querySelectorAll("nav button"))
    button.addEventListener("click", () => {
      const language = button.dataset.language;
      for (const other of document.querySelectorAll("nav button"))
        other.setAttribute("aria-pressed", String(other === button));
      for (const figure of document.querySelectorAll("figure[data-language]"))
        figure.hidden = language !== "all" && figure.dataset.language !== language;
    });
</script>
</body>
</html>
`;
}
