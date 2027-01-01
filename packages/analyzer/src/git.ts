import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChangedFile, DiffHunk, GitInfo } from './schema.js';

/**
 * Everything here only reads the repository. An older version is unpacked into a temporary
 * folder rather than checked out, so the user's files, index and stashes are never touched.
 */

const MAX_LINES = 3000;
const MAX_BYTES = 1_000_000;

function git(cwd: string, args: string[], input?: string): Buffer {
  return execFileSync('git', ['-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false', ...args], {
    cwd,
    input,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    maxBuffer: 512 * 1024 * 1024,
    timeout: 30_000,
  });
}
const text = (cwd: string, ...args: string[]) => git(cwd, args).toString('utf8').trim();
const list = (cwd: string, ...args: string[]) => git(cwd, args).toString('utf8').split('\0').filter(Boolean);
const attempt = <T>(run: () => T): T | null => {
  try {
    return run();
  } catch {
    return null;
  }
};

const DIFF = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules', '-M', '--relative'];
const untracked = (root: string) => list(root, 'ls-files', '--others', '--exclude-standard', '-z');

export const gitBranch = (root: string) => attempt(() => text(root, 'branch', '--show-current')) || null;

export function gitInfo(root: string): GitInfo {
  const info: GitInfo = { problem: null, branch: gitBranch(root), uncommitted: 0, branches: [], commits: [] };
  if (!attempt(() => text(root, '--version'))) return { ...info, problem: 'Git is not installed, so there is nothing to compare with.' };
  if (!attempt(() => text(root, 'rev-parse', '--show-toplevel'))) return { ...info, problem: 'This folder is not in a git repository, so there is no earlier version to compare with.' };
  if (!attempt(() => text(root, 'rev-parse', '--verify', 'HEAD'))) return { ...info, problem: 'This repository has no commits yet, so there is no earlier version to compare with.' };
  info.uncommitted = list(root, ...DIFF, '--name-only', '-z', 'HEAD', '--', '.').length + untracked(root).length;
  info.branches = text(root, 'for-each-ref', '--sort=-committerdate', '--count=60', '--format=%(refname)', 'refs/heads', 'refs/remotes')
    .split('\n')
    .filter((r) => r && !r.endsWith('/HEAD'))
    .map((r) => r.replace(/^refs\/(?:heads|remotes)\//, ''))
    .filter((r) => r !== info.branch);
  info.commits = list(root, 'log', '-n', '40', '-z', '--format=%H%x1f%s%x1f%cr%x1f%an', '--', '.').map((row) => {
    const [sha = '', subject = '', when = '', author = ''] = row.split('\x1f');
    return { sha, subject, when, author };
  });
  return info;
}

/** `HEAD`, a commit, or `branch:name`, which means the point where the current work left that branch. */
export function resolveBase(root: string, ref: string): { ref: string; sha: string; subject: string } {
  const branch = /^branch:(.+)$/.exec(ref)?.[1];
  let sha = attempt(() => text(root, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${branch ?? ref}^{commit}`));
  if (!sha) throw new Error(`Git does not know "${branch ?? ref}".`);
  if (branch) {
    sha = attempt(() => text(root, 'merge-base', sha!, 'HEAD'));
    if (!sha) throw new Error(`The current work and "${branch}" have no common starting point.`);
  }
  return { ref, sha, subject: text(root, 'log', '-1', '--format=%s', sha) };
}

/** Changed files between a commit and what is on disk now, new files included. */
export function changedFiles(root: string, sha: string): ChangedFile[] {
  const names = list(root, ...DIFF, '--name-status', '-z', sha, '--', '.');
  const files: ChangedFile[] = [];
  for (let i = 0; i < names.length; ) {
    const code = names[i++]![0]!;
    const first = names[i++]!;
    const renamed = code === 'R' || code === 'C';
    files.push({
      path: renamed ? names[i++]! : first,
      ...(code === 'R' && { oldPath: first }),
      status: code === 'A' || code === 'C' ? 'added' : code === 'D' ? 'deleted' : code === 'R' ? 'renamed' : 'modified',
      additions: 0,
      deletions: 0,
      hunks: [],
      topLevel: false,
    });
  }
  // Every line of a patch body starts with a space, +, - or \\, so this only splits headers.
  const patches = `\n${git(root, [...DIFF, '-U4', sha, '--', '.']).toString('utf8')}`.split('\ndiff --git ').slice(1);
  if (patches.length !== files.length) throw new Error('Git reported these changes in a form that could not be read. Is a merge in progress?');
  patches.forEach((patch, i) => readPatch(files[i]!, patch));

  for (const name of untracked(root)) {
    const file: ChangedFile = { path: name, status: 'added', additions: 0, deletions: 0, hunks: [], topLevel: false };
    const full = path.join(root, name);
    const stat = attempt(() => fs.lstatSync(full));
    if (!stat?.isFile()) continue;
    const body = stat.size <= MAX_BYTES ? attempt(() => fs.readFileSync(full)) : null;
    if (!body || body.includes(0)) file.binary = true;
    else {
      const lines = body.toString('utf8').split('\n');
      if (lines.at(-1) === '') lines.pop();
      file.additions = lines.length;
      file.truncated = lines.length > MAX_LINES;
      if (lines.length) file.hunks = [{ header: '', lines: lines.slice(0, MAX_LINES).map((t, n) => ({ kind: 'add', new: n + 1, text: t })) }];
    }
    files.push(file);
  }
  return files.sort((a, b) => a.path.localeCompare(b.path));
}

function readPatch(file: ChangedFile, patch: string) {
  let hunk: DiffHunk | undefined;
  let before = 0;
  let after = 0;
  let count = 0;
  for (const row of patch.split('\n')) {
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@ ?(.*)$/.exec(row);
    if (at) {
      before = Number(at[1]);
      after = Number(at[2]);
      hunk = { header: at[3]!, lines: [] };
      if (count < MAX_LINES) file.hunks.push(hunk);
      continue;
    }
    if (!hunk) {
      if (row.startsWith('Binary files ')) file.binary = true;
      continue;
    }
    const mark = row[0];
    if (mark !== ' ' && mark !== '+' && mark !== '-') continue; // "\\ No newline at end of file"
    if (mark === '+') file.additions++;
    if (mark === '-') file.deletions++;
    const line = {
      kind: mark === '+' ? ('add' as const) : mark === '-' ? ('del' as const) : ('same' as const),
      ...(mark !== '+' && { old: before++ }),
      ...(mark !== '-' && { new: after++ }),
      text: row.slice(1),
    };
    if (count++ < MAX_LINES) hunk.lines.push(line);
    else file.truncated = true;
  }
}

/** What the analyzer reads: code, templates that name functions, and project settings. */
const USEFUL = /\.(?:[cm]?[jt]s|[jt]sx|py|html?|vue|svelte|astro|ejs|hbs)$|(?:^|\/)(?:package\.json|[jt]sconfig[^/]*\.json|\.gitignore)$/;
const SETTINGS = ['.gitignore', 'package.json', 'tsconfig.json', 'tsconfig.base.json', 'jsconfig.json'];

/** Unpacks the folder as it was at a commit, hands it to `use`, then removes it. */
export function withVersion<T>(root: string, sha: string, use: (folder: string) => T): T {
  const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'loomi-')));
  try {
    const prefix = text(root, 'rev-parse', '--show-prefix');
    const wanted: { spec: string; to: string }[] = [];
    for (const row of list(root, 'ls-tree', '-r', '-l', '-z', sha)) {
      const m = /^(\d+) blob ([0-9a-f]+) +(\d+)\t([\s\S]+)$/.exec(row);
      if (!m || m[1] === '120000' || Number(m[3]) > MAX_BYTES) continue;
      const name = m[4]!;
      if (USEFUL.test(name) && !/(?:^|\/)node_modules\//.test(name)) wanted.push({ spec: m[2]!, to: prefix + name });
    }
    // Settings above the mapped folder still apply to it.
    const parts = prefix.split('/').filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const dir = parts.slice(0, i).map((p) => `${p}/`).join('');
      for (const name of SETTINGS) wanted.push({ spec: `${sha}:${dir}${name}`, to: dir + name });
    }

    fs.mkdirSync(path.join(temp, '.git')); // Tells the file walker where the repository starts.
    const folder = path.join(temp, prefix);
    fs.mkdirSync(folder, { recursive: true });
    const out = wanted.length ? git(root, ['cat-file', '--batch'], wanted.map((w) => `${w.spec}\n`).join('')) : Buffer.alloc(0);
    let at = 0;
    for (const { to } of wanted) {
      const eol = out.indexOf(10, at);
      const size = / blob (\d+)$/.exec(out.toString('utf8', at, eol))?.[1];
      at = eol + 1;
      if (size === undefined) continue; // "... missing"
      const full = path.join(temp, to);
      if (full.startsWith(temp + path.sep)) {
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, out.subarray(at, at + Number(size)));
      }
      at += Number(size) + 1;
    }
    return use(folder);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
