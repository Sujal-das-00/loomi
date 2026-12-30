import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const inside = (folder: string, file: string) => {
  const rel = path.relative(folder, file);
  return !!rel && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

function real(p: string): string | null {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

/** The file's full path, or null when it is missing or outside the mapped folder. */
export function fileInside(root: string, file: string): string | null {
  const full = path.resolve(root, file);
  const [folder, target] = [real(root), real(full)];
  if (!folder || !target || !inside(folder, target) || !fs.statSync(target).isFile()) return null;
  return full;
}

interface OpenWindow {
  /** What to hand back to VS Code to reach this window: a folder or a .code-workspace file. */
  target: string;
  folders: string[];
}

/**
 * What VS Code has open. It keeps one small database open per window, next to a file naming
 * the folder. Linux only: elsewhere this is empty and VS Code matches the exact folder itself.
 */
export function openWindows(): OpenWindow[] {
  if (process.platform !== 'linux') return [];
  const list = (dir: string) => {
    try {
      return fs.readdirSync(dir);
    } catch {
      return []; // The process ended, or belongs to someone else.
    }
  };
  const stores = new Set<string>();
  for (const pid of list('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      if (!fs.readFileSync(`/proc/${pid}/comm`, 'utf8').startsWith('code')) continue;
    } catch {
      continue;
    }
    for (const fd of list(`/proc/${pid}/fd`)) {
      try {
        const hit = /^(.*\/Code\/User\/workspaceStorage\/[^/]+)\/state\.vscdb$/.exec(fs.readlinkSync(`/proc/${pid}/fd/${fd}`));
        if (hit) stores.add(hit[1]!);
      } catch {
        // Closed while we were looking.
      }
    }
  }
  return [...stores].flatMap((store): OpenWindow[] => {
    try {
      const { folder, workspace } = JSON.parse(fs.readFileSync(path.join(store, 'workspace.json'), 'utf8'));
      if (typeof folder === 'string' && folder.startsWith('file:')) {
        const target = fileURLToPath(folder);
        return [{ target, folders: [target] }];
      }
      if (typeof workspace === 'string' && workspace.startsWith('file:')) {
        const target = fileURLToPath(workspace);
        const { folders } = JSON.parse(fs.readFileSync(target, 'utf8')) as { folders: { path?: string }[] };
        return [{ target, folders: folders.flatMap((f) => (f.path ? [path.resolve(path.dirname(target), f.path)] : [])) }];
      }
    } catch {
      // Not readable: treat that window as unknown.
    }
    return [];
  });
}

/** The open window that already shows this file: the mapped folder first, then the closest one around it. */
export function windowFor(root: string, file: string, windows: OpenWindow[]): string {
  const target = real(file) ?? file;
  const home = real(root) ?? root;
  let best: { target: string; score: number } | undefined;
  for (const w of windows) {
    for (const f of w.folders) {
      const folder = real(f);
      if (!folder || !inside(folder, target)) continue;
      const score = folder === home ? Infinity : folder.length;
      if (!best || score > best.score) best = { target: w.target, score };
    }
  }
  return best?.target ?? root;
}

function command(): string {
  const known: Partial<Record<NodeJS.Platform, string[]>> = {
    darwin: ['/Applications', path.join(os.homedir(), 'Applications')].map((d) => `${d}/Visual Studio Code.app/Contents/Resources/app/bin/code`),
    // The `code` command is a batch file there, which cannot be started safely with a path in it.
    win32: [process.env.LOCALAPPDATA && `${process.env.LOCALAPPDATA}\\Programs`, process.env.ProgramFiles].flatMap((d) => (d ? [`${d}\\Microsoft VS Code\\Code.exe`] : [])),
  };
  return known[process.platform]?.find((p) => fs.existsSync(p)) ?? 'code';
}

const WAIT = 15_000;

/**
 * Shows a line in VS Code. `--new-window` with a folder goes to the window that has the folder
 * open, and starts one only when there is none. The folder is always passed: without it,
 * VS Code would put the file in whichever window was used last.
 */
export function openInVsCode(root: string, file: string, line: number): Promise<void> {
  const args = ['--new-window', windowFor(root, file, openWindows()), '--goto', `${file}:${line}`];
  return new Promise((resolve, reject) => {
    const child = spawn(command(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let problem = '';
    child.stderr.on('data', (chunk) => (problem = (problem + chunk).slice(-400)));
    const timer = setTimeout(() => {
      child.unref();
      resolve(); // Slow to start, but on its way.
    }, WAIT);
    child.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(new Error(error.code === 'ENOENT' ? 'VS Code was not found. In VS Code, run “Shell Command: Install \'code\' command in PATH”, then try again.' : `VS Code did not start: ${error.message}`));
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code) reject(new Error(`VS Code did not open the file: ${problem.trim() || `exit code ${code}`}`));
      else resolve();
    });
  });
}
