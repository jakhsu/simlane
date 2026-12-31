import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { attempt, run } from "./process.ts";
import { escapeHtml, readSheet, type ScreenResult, type ScreenSheet } from "./screens-sheet.ts";

/** The section of a pull request body that `simlane screens --pr` fills. */
export const PR_SCREENS_START = "<!-- pr-screens:start -->";
export const PR_SCREENS_END = "<!-- pr-screens:end -->";

/**
 * Outside `refs/heads/`, so a clone or fetch with the default refspec never downloads the images,
 * and no workflow runs on them.
 */
export const PR_SCREENS_REF_PREFIX = "refs/pr-screens/";

const IMAGE_MAX_BYTES = 1024 * 1024;
const TOTAL_MAX_BYTES = 30 * 1024 * 1024;
const THUMB_WIDTH = 220;
// Long side of the JPEG. 1300 px keeps small text readable at about 100 KB.
const IMAGE_LONG_SIDE = 1300;

const TEXT = {
  en: {
    title: "Screens",
    about:
      "Made by `simlane screens --pr`; the next run replaces this section. Click an image to enlarge it.",
    source: (name: string, from: string) => `- **${name}**: ${from}`,
    separator: ", ",
    missing: "Not captured",
    failed: "Failed: ",
  },
  "zh-TW": {
    title: "畫面",
    about: "由 `simlane screens --pr` 產生，重跑會換掉這一段。點圖看大圖。",
    source: (name: string, from: string) => `- **${name}**：${from}`,
    separator: "，",
    missing: "沒有拍",
    failed: "沒拍到：",
  },
} as const;

export type PrLanguage = keyof typeof TEXT;

/** Shrinks a screenshot to a JPEG of about 100 KB. */
export async function convertToJpeg(png: string, jpg: string) {
  run([
    ...["sips", "-s", "format", "jpeg", "-s", "formatOptions", "72"],
    ...["-Z", String(IMAGE_LONG_SIDE), png, "--out", jpg],
  ]);
}

export function githubWebUrl(remoteUrl: string): string | undefined {
  const match = /github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/.exec(remoteUrl.trim());
  return match ? `https://github.com/${match[1]}/${match[2]}` : undefined;
}

export type PrScreensColumn = { name: string; sheet: ScreenSheet };

export function prScreensRef(branch: string) {
  return `${PR_SCREENS_REF_PREFIX}${branch}`;
}

/** The folder name becomes a path in the commit and the column title, so keep it plain. */
export function columnName(folder: string) {
  const name = basename(folder)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!name)
    throw new Error(`Cannot name a column after ${folder}. Use a folder like .screens/after.`);
  return name;
}

export function prScreensImage(column: string, result: Pick<ScreenResult, "state" | "language">) {
  return `${column}/${result.state}-${result.language}.jpg`;
}

/** One row per state and language that any column has, in the order the columns list them. */
function rowKeys(columns: readonly PrScreensColumn[]) {
  const keys: { state: ScreenResult["state"]; language: ScreenResult["language"] }[] = [];
  for (const column of columns)
    for (const result of column.sheet.results)
      if (!keys.some((key) => key.state === result.state && key.language === result.language))
        keys.push({ state: result.state, language: result.language });
  return keys;
}

export function buildPrScreensBlock(options: {
  columns: readonly PrScreensColumn[];
  repoUrl: string;
  commit: string;
  language?: PrLanguage;
}) {
  const { columns, repoUrl, commit } = options;
  const text = TEXT[options.language ?? "en"];
  const sources = columns.map(({ name, sheet }) =>
    text.source(
      name,
      [
        escapeHtml(sheet.device),
        `\`${escapeHtml(sheet.commit)}\``,
        ...Object.entries(sheet.options).map(
          ([option, value]) => `${escapeHtml(option)} \`${escapeHtml(value)}\``,
        ),
        sheet.createdAt.slice(0, 10),
      ].join(text.separator),
    ),
  );
  const header = columns.map(({ name }) => `<th>${escapeHtml(name)}</th>`).join("");
  const rows = rowKeys(columns).map((key) => {
    const cells = columns.map(({ name, sheet }) => {
      const result = sheet.results.find(
        (entry) => entry.state === key.state && entry.language === key.language,
      );
      if (!result) return `<td valign="top">${text.missing}</td>`;
      if (result.error !== undefined)
        return `<td valign="top">${text.failed}${escapeHtml(result.error)}</td>`;
      const url = `${repoUrl}/raw/${commit}/${prScreensImage(name, result)}`;
      const notes = (result.notes ?? []).map((note) => `<br><sub>⚠️ ${escapeHtml(note)}</sub>`);
      const alt = escapeHtml(`${name} ${key.state} ${key.language}`);
      return `<td valign="top"><a href="${url}"><img src="${url}" width="${THUMB_WIDTH}" alt="${alt}"></a>${notes.join("")}</td>`;
    });
    const description = columns.map(({ sheet }) => sheet.states[key.state]).find(Boolean) ?? "";
    const label = `<b>${escapeHtml(key.state)}</b><br>${escapeHtml(key.language)}<br><sub>${escapeHtml(description)}</sub>`;
    return `<tr>\n<td valign="top">${label}</td>\n${cells.join("\n")}\n</tr>`;
  });
  return `${PR_SCREENS_START}
## ${text.title}

${text.about}

${sources.join("\n")}

<table>
<tr><th></th>${header}</tr>
${rows.join("\n")}
</table>
${PR_SCREENS_END}`;
}

/** Replaces the block in a pull request body, or puts it before the evidence section. */
export function insertPrScreensBlock(body: string, block: string) {
  const start = body.indexOf(PR_SCREENS_START);
  const end = body.indexOf(PR_SCREENS_END);
  if (start !== -1 && end > start)
    return body.slice(0, start) + block + body.slice(end + PR_SCREENS_END.length);
  const evidence = body.search(/^<details>/m);
  if (evidence !== -1) return `${body.slice(0, evidence)}${block}\n\n${body.slice(evidence)}`;
  return `${body.trimEnd()}\n\n${block}\n`;
}

async function readColumn(folder: string): Promise<PrScreensColumn> {
  return { name: columnName(folder), sheet: await readSheet(folder) };
}

/**
 * Pushes the screenshots in each folder, as JPEGs, to `refs/pr-screens/<branch>` as one commit
 * with no parent, and returns the pull request section that shows them side by side.
 */
export async function publishPrScreens(options: {
  folders: readonly string[];
  branch: string;
  repoRoot: string;
  language?: PrLanguage;
  remote?: string;
  convert?: (png: string, jpg: string) => Promise<void>;
}) {
  if (options.folders.length === 0) throw new Error("Give at least one --output folder.");
  if (["main", "master", "HEAD", ""].includes(options.branch))
    throw new Error("Run this on the pull request's branch, not on main.");
  const remote = options.remote ?? "origin";
  const convert = options.convert ?? convertToJpeg;
  const git = (...args: string[]) => run(["git", ...args], { cwd: options.repoRoot }).trim();
  const columns = await Promise.all(options.folders.map(readColumn));
  const names = columns.map((column) => column.name);
  const repeated = names.find((name, index) => names.indexOf(name) !== index);
  if (repeated) throw new Error(`Two folders are both named ${repeated}. Rename one.`);
  if (!columns.some((column) => column.sheet.results.some((result) => !result.error)))
    throw new Error("No screenshot was captured in these folders.");

  const remoteUrl = git("remote", "get-url", remote);
  const repoUrl = githubWebUrl(remoteUrl) ?? remoteUrl;
  const stage = await mkdtemp(join(tmpdir(), "simlane-pr-screens-"));
  const tree = join(stage, "tree");
  try {
    let total = 0;
    for (const [index, column] of columns.entries()) {
      await mkdir(join(tree, column.name), { recursive: true });
      for (const result of column.sheet.results) {
        if (result.error !== undefined) continue;
        const target = join(tree, prScreensImage(column.name, result));
        await convert(join(options.folders[index]!, result.filename), target);
        const { size } = await stat(target);
        if (size > IMAGE_MAX_BYTES)
          throw new Error(`${prScreensImage(column.name, result)} is over 1 MB as a JPEG.`);
        total += size;
      }
    }
    if (total > TOTAL_MAX_BYTES)
      throw new Error(
        `The images add up to ${(total / 1024 / 1024).toFixed(1)} MB, over ${TOTAL_MAX_BYTES / 1024 / 1024} MB. Capture fewer states or languages.`,
      );

    // A separate index and work tree keep the checkout and its index untouched.
    const env = {
      GIT_DIR: git("rev-parse", "--absolute-git-dir"),
      GIT_INDEX_FILE: join(stage, "index"),
      GIT_WORK_TREE: tree,
    };
    run(["git", "add", "--all", "--", "."], { cwd: tree, env });
    const treeId = run(["git", "write-tree"], { cwd: tree, env }).trim();
    const commit = git("commit-tree", treeId, "-m", `pr-screens: ${options.branch}`);
    const ref = prScreensRef(options.branch);
    // Force: a new capture replaces the last one, so the ref holds one commit. Links use the
    // commit hash, so a reader never sees images that do not match the section's captions.
    git("push", "--force", remote, `${commit}:${ref}`);
    return {
      ref,
      commit,
      block: buildPrScreensBlock({ columns, repoUrl, commit, language: options.language }),
    };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

/** `simlane screens --pr`: pushes the folders' images and fills the open pull request's section. */
export async function publishToPull(options: {
  folders: readonly string[];
  repoRoot: string;
  language?: PrLanguage;
}) {
  const { repoRoot, language } = options;
  const folders = options.folders
    .map((folder) => resolve(folder))
    .filter((folder) => {
      const captured = existsSync(join(folder, "manifest.json"));
      if (!captured) console.log(`Skipping ${folder}: it has no manifest.json.`);
      return captured;
    });
  const branch = attempt(["git", "branch", "--show-current"], { cwd: repoRoot }).stdout.trim();
  const published = await publishPrScreens({ folders, branch, repoRoot, language });
  console.log(`Pushed the screenshots to ${published.ref} (${published.commit.slice(0, 8)}).`);
  const fields = ["--state", "open", "--json", "number,body,url"];
  const pulls = JSON.parse(
    run(["gh", "pr", "list", "--head", branch, ...fields], { cwd: repoRoot }),
  ) as { number: number; body: string; url: string }[];
  const pull = pulls[0];
  if (!pull) {
    const saved = join(repoRoot, ".screens/pr-screens.md");
    await mkdir(dirname(saved), { recursive: true });
    await writeFile(saved, `${published.block}\n`);
    console.log(
      `No open pull request for ${branch}. Saved the section to ${saved}; put it in the body, or ` +
        "run this again after you open the pull request.",
    );
    return;
  }
  const folder = await mkdtemp(join(tmpdir(), "simlane-pr-body-"));
  try {
    const body = join(folder, "body.md");
    await writeFile(body, insertPrScreensBlock(pull.body, published.block));
    run(["gh", "pr", "edit", String(pull.number), "--body-file", body], { cwd: repoRoot });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
  console.log(`Updated the ${TEXT[language ?? "en"].title} section of ${pull.url}`);
}
