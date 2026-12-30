import fs from 'node:fs';
import path from 'node:path';
import { ts } from 'ts-morph';
import type { WalkResult } from '../walk.js';

export interface PackageInfo {
  dir: string;
  json: any;
}

export interface JsProgram {
  files: ts.SourceFile[];
  checker: ts.TypeChecker;
  packages: PackageInfo[];
  /** The package.json that governs a file. */
  packageOf(file: string): PackageInfo | undefined;
  resolveModule(specifier: string, fromFile: string): string | undefined;
  /** A scanned file by its full path. */
  file(path: string): ts.SourceFile | undefined;
}

const EXTENSIONS = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts'];

interface PathRules {
  dir: string;
  baseUrl?: string;
  paths: [pattern: string, targets: string[]][];
}

function readJson(file: string): any {
  try {
    return ts.parseConfigFileTextToJson(file, fs.readFileSync(file, 'utf8')).config ?? {};
  } catch {
    return {};
  }
}

function readPathRules(file: string, depth = 0): Omit<PathRules, 'dir'> {
  const config = readJson(file);
  const dir = path.dirname(file);
  const options = config.compilerOptions ?? {};
  let inherited: Omit<PathRules, 'dir'> = { paths: [] };
  const parents = ([] as unknown[]).concat(config.extends ?? []);
  for (const parent of parents) {
    if (typeof parent !== 'string' || !parent.startsWith('.') || depth > 4) continue;
    const target = path.resolve(dir, parent.endsWith('.json') ? parent : `${parent}.json`);
    inherited = readPathRules(target, depth + 1);
  }
  const baseUrl = options.baseUrl ? path.resolve(dir, options.baseUrl) : inherited.baseUrl;
  const paths = options.paths
    ? Object.entries(options.paths as Record<string, string[]>).map(
        ([pattern, targets]) =>
          [pattern, targets.map((t) => path.resolve(baseUrl ?? dir, t))] as [string, string[]],
      )
    : inherited.paths;
  return { baseUrl, paths };
}

function exportTarget(entry: any): string | undefined {
  if (typeof entry === 'string') return entry;
  if (Array.isArray(entry)) return entry.map(exportTarget).find(Boolean);
  if (entry && typeof entry === 'object') {
    for (const key of ['source', 'import', 'default', 'require', 'node', 'types']) {
      const target = exportTarget(entry[key]);
      if (target) return target;
    }
  }
  return undefined;
}

export function createJsProgram(root: string, walked: WalkResult): JsProgram {
  const sources = walked.code;

  const packages: PackageInfo[] = walked.packageJsons
    .map((file) => ({ dir: path.dirname(file), json: readJson(file) }))
    .sort((a, b) => b.dir.length - a.dir.length);
  // Scanning a subfolder: its package.json may live above the scanned root.
  for (let dir = path.dirname(root), i = 0; i < 4 && !packages.some((p) => root.startsWith(p.dir)); i++) {
    const file = path.join(dir, 'package.json');
    if (fs.existsSync(file)) packages.push({ dir, json: readJson(file) });
    dir = path.dirname(dir);
  }
  const packageOf = (file: string) => packages.find((p) => file.startsWith(p.dir + path.sep));

  const rules: PathRules[] = walked.tsconfigs
    .map((file) => ({ dir: path.dirname(file), ...readPathRules(file) }))
    .filter((r) => r.baseUrl || r.paths.length)
    .sort((a, b) => b.dir.length - a.dir.length);

  const asFile = (base: string): string | undefined => {
    if (sources.has(base)) return base;
    // `./x.js` in TypeScript source means `./x.ts` on disk.
    const bare = base.replace(/\.[cm]?jsx?$/, '');
    for (const stem of bare === base ? [base] : [bare, base]) {
      for (const ext of EXTENSIONS) if (sources.has(stem + ext)) return stem + ext;
    }
    for (const ext of EXTENSIONS) {
      const index = path.join(base, `index${ext}`);
      if (sources.has(index)) return index;
    }
    return undefined;
  };

  const viaPaths = (specifier: string, from: string): string | undefined => {
    for (const rule of rules) {
      if (!from.startsWith(rule.dir + path.sep)) continue;
      for (const [pattern, targets] of rule.paths) {
        const star = pattern.indexOf('*');
        let rest = '';
        if (star < 0) {
          if (specifier !== pattern) continue;
        } else {
          const head = pattern.slice(0, star);
          const tail = pattern.slice(star + 1);
          if (!specifier.startsWith(head) || !specifier.endsWith(tail)) continue;
          rest = specifier.slice(head.length, specifier.length - tail.length);
        }
        for (const target of targets) {
          const hit = asFile(target.replace('*', rest));
          if (hit) return hit;
        }
      }
      const hit = rule.baseUrl && asFile(path.join(rule.baseUrl, specifier));
      if (hit) return hit;
    }
    return undefined;
  };

  /** Monorepo siblings: `@app/shared/constants` -> packages/shared/... */
  const viaWorkspace = (specifier: string): string | undefined => {
    for (const { dir, json } of packages) {
      const name = json.name;
      if (!name || (specifier !== name && !specifier.startsWith(`${name}/`))) continue;
      const sub = specifier.slice(name.length + 1);
      const key = sub ? `./${sub}` : '.';
      const exportsField = json.exports;
      let target: string | undefined;
      if (exportsField && typeof exportsField === 'object') {
        target = exportTarget(exportsField[key]);
        if (!target) {
          for (const [pattern, value] of Object.entries(exportsField)) {
            const star = pattern.indexOf('*');
            if (star < 0 || !key.startsWith(pattern.slice(0, star))) continue;
            const rest = key.slice(star, key.length - (pattern.length - star - 1));
            target = exportTarget(value)?.replace('*', rest);
          }
        }
        if (!target && !sub) target = exportTarget(exportsField);
      } else if (!sub) {
        target = exportTarget(exportsField) ?? json.module ?? json.main;
      }
      const candidates = [target, sub, sub && `src/${sub}`, !sub && 'src/index', !sub && 'index'];
      for (const candidate of candidates) {
        const hit = candidate && asFile(path.join(dir, candidate));
        if (hit) return hit;
      }
    }
    return undefined;
  };

  const cache = new Map<string, string | undefined>();
  const resolveModule = (specifier: string, from: string): string | undefined => {
    const key = `${path.dirname(from)}\0${specifier}`;
    if (cache.has(key)) return cache.get(key);
    const hit = /^\.{0,2}\/|^\.{1,2}$/.test(specifier)
      ? asFile(path.resolve(path.dirname(from), specifier))
      : viaPaths(specifier, from) ?? viaWorkspace(specifier);
    cache.set(key, hit);
    return hit;
  };

  const parsed = new Map<string, ts.SourceFile>();
  const options: ts.CompilerOptions = {
    allowJs: true,
    noLib: true,
    noEmit: true,
    types: [],
    jsx: ts.JsxEmit.Preserve,
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    esModuleInterop: true,
    experimentalDecorators: true,
  };
  // The host only knows scanned files, so nothing outside the folder is ever read and
  // the target repo does not need its dependencies installed.
  const host = {
    getSourceFile(file: string, languageVersion: ts.ScriptTarget) {
      const text = sources.get(file);
      if (text === undefined) return undefined;
      let sf = parsed.get(file);
      if (!sf) {
        // Plain .js files may still contain JSX.
        const kind = /\.[cm]?jsx?$/.test(file) ? ts.ScriptKind.JSX : undefined;
        sf = ts.createSourceFile(file, text, languageVersion, true, kind);
        parsed.set(file, sf);
      }
      return sf;
    },
    getDefaultLibFileName: () => 'lib.d.ts',
    writeFile() {},
    getCurrentDirectory: () => root,
    getCanonicalFileName: (f: string) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (f: string) => sources.has(f),
    readFile: (f: string) => sources.get(f),
    resolveModuleNames: (names: string[], from: string) =>
      names.map((name) => {
        const hit = resolveModule(name, from);
        return hit
          ? { resolvedFileName: hit, extension: path.extname(hit), isExternalLibraryImport: false }
          : undefined;
      }),
    resolveTypeReferenceDirectives: (names: unknown[]) => names.map(() => undefined),
  } as unknown as ts.CompilerHost;

  const program = ts.createProgram([...sources.keys()], options, host);
  return {
    files: program.getSourceFiles().filter((f) => sources.has(f.fileName)),
    checker: program.getTypeChecker(),
    packages,
    packageOf,
    resolveModule,
    file: (f) => parsed.get(f),
  };
}
