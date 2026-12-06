import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { HOME_DIR } from "./chrome.js";
import { isFilmNo } from "./film-numbers.js";

const DEFAULT_OUTPUT = process.env.FLOW_MCP_OUTPUT ?? join(homedir(), "flow-mcp-out");

/** Default ~/flow-mcp-out when no custom root is saved in Settings. */
export function defaultOutputRoot(): string {
  return resolve(DEFAULT_OUTPUT);
}

const FILE = join(HOME_DIR, "film-output.json");

type Store = { root?: string };

function load(): Store {
  try {
    if (!existsSync(FILE)) return {};
    const raw = JSON.parse(readFileSync(FILE, "utf8")) as Store;
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function persist(store: Store): void {
  mkdirSync(HOME_DIR, { recursive: true });
  const tmp = `${FILE}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  renameSync(tmp, FILE);
}

/** Root where new films are written — custom folder from Settings, else ~/flow-mcp-out. */
export function effectiveOutputRoot(): string {
  return getFilmsRoot() || defaultOutputRoot();
}

/** Saved custom films root from Settings, or "" to use defaultOutputRoot(). */
export function getFilmsRoot(): string {
  const root = String(load().root || "").trim();
  if (!root) return "";
  const abs = resolve(root);
  return existsSync(abs) && statSync(abs).isDirectory() ? abs : "";
}

export function filmsRootStatus(): { root: string; saved: string; default_root: string; using_default: boolean } {
  const saved = String(load().root || "").trim();
  const custom = getFilmsRoot();
  return {
    root: effectiveOutputRoot(),
    saved,
    default_root: defaultOutputRoot(),
    using_default: !custom,
  };
}

export function projectDirForFilm(project: string, hook?: string): string {
  const root = effectiveOutputRoot();
  const folder = filmFolderName(project, hook || "");
  return resolve(join(root, folder));
}

export function ensureProjectDirForFilm(project: string, hook?: string): string {
  const dir = projectDirForFilm(project, hook);
  mkdirSync(dir, { recursive: true });
  return dir;
}

const SCENE_CLIP = /\.(mp4|webm|mov|m4v)$/i;

/** Count scene downloads in a film folder (`scene-NN` or `0054-N`). */
export function countSceneClipVideos(dir: string, project?: string): number {
  if (!existsSync(dir)) return 0;
  let n = 0;
  const no = String(project || "").trim();
  for (const name of readdirSync(dir)) {
    if (!SCENE_CLIP.test(name)) continue;
    const stem = name.replace(/\.[^.]+$/i, "");
    if (/^scene-\d+/i.test(stem)) {
      n++;
      continue;
    }
    if (no && isFilmNo(no) && new RegExp(`^${no.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-\\d+`, "i").test(stem)) n++;
  }
  return n;
}

function filmDirMatchesProject(dir: string, project: string): boolean {
  const no = String(project || "").trim();
  if (!no) return false;
  const name = basename(dir);
  return name === no || name.startsWith(`${no} -`) || name.startsWith(`${no}-`);
}

/**
 * Folder that actually holds this film's scene clips — custom Settings root, hook folder, or legacy ~/flow-mcp-out.
 * Falls back to {@link projectDirForFilm} when nothing is on disk yet (merge may create it).
 */
export function resolveFilmProjectDir(
  project: string,
  hook?: string,
  opts?: { localPaths?: (string | undefined)[] },
): string {
  const canonical = projectDirForFilm(project, hook);
  if (countSceneClipVideos(canonical, project) > 0) return canonical;

  let bestDir = "";
  let bestCount = 0;
  const consider = (dir: string) => {
    const c = countSceneClipVideos(dir, project);
    if (c > bestCount) {
      bestCount = c;
      bestDir = dir;
    }
  };

  for (const raw of opts?.localPaths ?? []) {
    const t = String(raw || "").trim();
    if (!t) continue;
    const abs = resolve(t);
    if (!existsSync(abs)) continue;
    if (!isUnderFilmsOutput(abs)) continue;
    consider(resolve(dirname(abs)));
  }

  for (const dir of listFilmProjectDirs()) {
    if (filmDirMatchesProject(dir, project)) consider(dir);
  }

  if (bestCount > 0) return bestDir;
  return canonical;
}

/** True when abs path lies under the default or custom films root. */
export function isUnderFilmsOutput(absPath: string): boolean {
  const abs = resolve(absPath);
  for (const root of [effectiveOutputRoot(), defaultOutputRoot()]) {
    const rel = relative(root, abs);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return true;
  }
  return false;
}

export function listFilmProjectDirs(): string[] {
  const seen = new Set<string>();
  const roots = getFilmsRoot() ? [effectiveOutputRoot(), defaultOutputRoot()] : [effectiveOutputRoot()];
  const out: string[] = [];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const d of readdirSync(root, { withFileTypes: true })) {
      if (!d.isDirectory() || seen.has(d.name)) continue;
      seen.add(d.name);
      out.push(join(root, d.name));
    }
  }
  return out;
}

export function assertFilmsRoot(root: string): string {
  const abs = resolve(String(root || "").trim());
  if (!isAbsolute(abs)) throw new Error("Choose a full folder path.");
  const home = resolve(homedir());
  if (abs === "/" || abs === home || abs === resolve("/Users") || abs === resolve("/Volumes")) {
    throw new Error("Pick a folder inside your home folder, not the home folder itself.");
  }
  if (!existsSync(abs) || !statSync(abs).isDirectory()) throw new Error("That folder does not exist.");
  return abs;
}

export function saveFilmsRoot(root: string): { root: string } {
  const trimmed = String(root || "").trim();
  if (!trimmed) {
    persist({});
    return { root: "" };
  }
  const abs = assertFilmsRoot(trimmed);
  persist({ root: abs });
  return { root: abs };
}

/** `0001 - Tại sao lại vậy ?` — keeps the hook, drops characters a folder name cannot hold. */
export function filmFolderName(project: string, hook: string): string {
  const no = String(project || "").trim();
  let title = String(hook || "")
    .replace(/[\u0000-\u001f]/g, "")
    .replace(/[\\/]/g, " ")
    .replace(/:/g, " - ")
    .replace(/\s+/g, " ")
    .trim();
  if (process.platform === "win32") title = title.replace(/[<>"|?*]/g, "").trim();
  if (title.length > 80) title = title.slice(0, 80).trim();
  title = title.replace(/[. ]+$/g, "");
  if (isFilmNo(no) && title) return `${no} - ${title}`;
  if (isFilmNo(no)) return no;
  return title || no.replace(/[\\/]/g, " ").trim() || "film";
}

/**
 * After a successful merge, copy the final video into `<root>/<0001 - hook>/` and remove it from the working folder.
 * With no root saved, the working-folder path is kept.
 */
export function placeMergedFilm(input: { source: string; project: string; hook?: string }): { path: string; folder: string; moved: boolean } {
  const source = resolve(input.source);
  if (!existsSync(source)) throw new Error(`Merged video is missing: ${source}`);
  const folder = projectDirForFilm(input.project, input.hook || "");
  mkdirSync(folder, { recursive: true });
  const dest = join(folder, basename(source));
  if (dest === source || (isUnderFilmsOutput(source) && resolve(dirnameOf(source)) === resolve(folder))) {
    return { path: source, folder, moved: false };
  }
  const customRoot = getFilmsRoot();
  if (!customRoot) return { path: source, folder: dirnameOf(source), moved: false };
  copyFileSync(source, dest);
  try {
    unlinkSync(source);
  } catch {
    /* the copy in the films folder is the one that counts */
  }
  return { path: dest, folder, moved: true };
}

function dirnameOf(p: string): string {
  return resolve(p, "..");
}

/** Native folder picker. Cancel returns `{ cancelled: true }`. */
export function pickFilmsFolder(): { root?: string; cancelled?: boolean } {
  try {
    let picked = "";
    if (process.platform === "darwin") {
      picked = execFileSync(
        "osascript",
        ["-e", 'POSIX path of (choose folder with prompt "Chọn thư mục gốc lưu film TedVerse")'],
        { encoding: "utf8", timeout: 120_000 },
      );
    } else if (process.platform === "win32") {
      picked = execFileSync(
        "powershell",
        [
          "-NoProfile",
          "-Command",
          "Add-Type -AssemblyName System.Windows.Forms; $d = New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description = 'Choose the folder for merged films'; if ($d.ShowDialog() -eq 'OK') { $d.SelectedPath }",
        ],
        { encoding: "utf8", timeout: 120_000 },
      );
    } else {
      picked = execFileSync("zenity", ["--file-selection", "--directory", "--title=Merged films"], {
        encoding: "utf8",
        timeout: 120_000,
      });
    }
    const root = picked.replace(/[\r\n]+/g, "").replace(/\/$/, "");
    if (!root) return { cancelled: true };
    return saveFilmsRoot(root);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/cancel|(-128)|user canceled/i.test(message)) return { cancelled: true };
    throw new Error(message.includes("zenity") ? "Could not open a folder picker. Paste the folder path and press Save." : message);
  }
}
