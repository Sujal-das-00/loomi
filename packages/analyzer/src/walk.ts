import fs from 'node:fs';
import path from 'node:path';
import ignore, { type Ignore } from 'ignore';

const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'bower_components',
  '__snapshots__',
  '__pycache__',
  'venv',
  'site-packages',
]);
/** Generated when beside a package.json; anywhere else (src/vendor, src/build) it is source. */
const OUTPUT_DIRS = new Set(['build', 'out', 'coverage']);
const CODE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const PYTHON = /\.py$/;
const TEMPLATE = /\.(?:html?|vue|svelte|astro|ejs|hbs)$/;
const MAX_FILE_BYTES = 1_000_000;
const MAX_FILES = 6000;

export interface WalkResult {
  /** Absolute path -> source text. */
  code: Map<string, string>;
  /** Absolute path -> Python source text. */
  pyCode: Map<string, string>;
  /** Text of templates that can reference functions by name (inline scripts, SFCs). */
  templates: string[];
  packageJsons: string[];
  tsconfigs: string[];
  notices: string[];
}

interface Rules {
  dir: string;
  matcher: Ignore;
}

function readRules(dir: string): Rules | null {
  try {
    return { dir, matcher: ignore().add(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8')) };
  } catch {
    return null;
  }
}

const toPosix = (p: string) => p.split(path.sep).join('/');

function isIgnored(rules: Rules[], full: string, isDir: boolean): boolean {
  let ignored = false;
  for (const rule of rules) {
    const rel = toPosix(path.relative(rule.dir, full));
    if (!rel || rel.startsWith('..')) continue;
    const result = rule.matcher.test(isDir ? `${rel}/` : rel);
    if (result.ignored) ignored = true;
    else if (result.unignored) ignored = false;
  }
  return ignored;
}

/** .gitignore files above the scanned folder still apply, up to the repository root. */
function inheritedRules(root: string): Rules[] {
  const above: string[] = [];
  let dir = root;
  while (!fs.existsSync(path.join(dir, '.git'))) {
    const parent = path.dirname(dir);
    if (parent === dir) return [];
    dir = parent;
    above.unshift(dir);
  }
  const rules = above.map(readRules).filter((r): r is Rules => r !== null);
  // Someone who points at an ignored folder on purpose wants to see it.
  return isIgnored(rules, root, true) ? [] : rules;
}

function looksMinified(text: string): boolean {
  if (text.length < 5000) return false;
  const lines = text.split('\n').length;
  return text.length / lines > 400;
}

export function walk(root: string): WalkResult {
  const result: WalkResult = { code: new Map(), pyCode: new Map(), templates: [], packageJsons: [], tsconfigs: [], notices: [] };
  let tooLarge = 0;
  let minified = 0;
  let unreadable = 0;
  let capped = false;
  const output: string[] = [];
  const singleFile: string[] = [];

  const visit = (dir: string, inherited: Rules[]) => {
    const own = readRules(dir);
    const rules = own ? [...inherited, own] : inherited;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      unreadable++;
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    const isPackage = entries.some((e) => e.name === 'package.json');
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith('.') || entry.name.endsWith('.egg-info')) continue;
        if (isIgnored(rules, full, true)) continue;
        if (isPackage && OUTPUT_DIRS.has(entry.name)) output.push(toPosix(path.relative(root, full)));
        else visit(full, rules);
        continue;
      }
      if (!entry.isFile() || isIgnored(rules, full, false)) continue;
      if (entry.name === 'package.json') result.packageJsons.push(full);
      else if (/^[jt]sconfig(\..+)?\.json$/.test(entry.name)) result.tsconfigs.push(full);

      const isCode = CODE.test(entry.name) && !/\.d\.[cm]?ts$/.test(entry.name);
      const isPython = PYTHON.test(entry.name);
      const isTemplate = TEMPLATE.test(entry.name);
      if (!isCode && !isPython && !isTemplate) continue;
      if (/\.min\.[cm]?js$/.test(entry.name)) {
        minified++;
        continue;
      }
      if ((isCode || isPython) && result.code.size + result.pyCode.size >= MAX_FILES) {
        capped = true;
        continue;
      }
      try {
        if (fs.statSync(full).size > MAX_FILE_BYTES) {
          if (isCode || isPython) tooLarge++;
          continue;
        }
        const text = fs.readFileSync(full, 'utf8');
        if (isTemplate) {
          result.templates.push(text);
          if (/\.(?:vue|svelte|astro)$/.test(entry.name)) singleFile.push(path.extname(entry.name));
        } else if (isPython) {
          result.pyCode.set(full, text);
        } else if (looksMinified(text)) minified++;
        else result.code.set(full, text);
      } catch {
        unreadable++;
      }
    }
  };
  visit(root, inheritedRules(root));

  if (capped) result.notices.push(`Only the first ${MAX_FILES} files were mapped. Open a subfolder to see the rest.`);
  if (output.length) result.notices.push(`Skipped build output: ${output.join(', ')}. Open that folder directly to map it.`);
  if (singleFile.length) result.notices.push(`${singleFile.length} ${[...new Set(singleFile)].join(' / ')} file(s) are not drawn. React and Next.js are supported so far.`);
  if (tooLarge) result.notices.push(`Skipped ${tooLarge} file(s) over 1 MB.`);
  if (minified) result.notices.push(`Skipped ${minified} minified file(s).`);
  if (unreadable) result.notices.push(`Could not read ${unreadable} file(s) or folder(s).`);
  return result;
}
