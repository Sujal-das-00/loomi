import fs from 'node:fs';
import path from 'node:path';
import { diffGraphs } from './diff.js';
import { changedFiles, gitBranch, resolveBase, withVersion } from './git.js';
import { analyzeJs } from './js/analyze.js';
import type { Analysis, Review } from './schema.js';
import { walk } from './walk.js';

export * from './schema.js';
export { gitInfo } from './git.js';

/**
 * Maps one folder. JS/TS is the only front end today; another language would add its own
 * `analyzeX(root, files)` returning the same `Analysis`, merged here.
 */
export function analyze(folder: string): Analysis {
  const started = Date.now();
  const root = fs.realpathSync(path.resolve(folder));
  if (!fs.statSync(root).isDirectory()) throw new Error(`Not a folder: ${root}`);
  const analysis = analyzeJs(root, walk(root), started);
  analysis.graph.branch = gitBranch(root);
  return analysis;
}

/** The last older version that was mapped. A commit never changes, so it stays valid. */
let cached: { key: string; analysis: Analysis } | null = null;

/** Compares what is on disk, already mapped as `head`, with an earlier commit. */
export function review(head: Analysis, ref: string): Review {
  const { root } = head.graph;
  const base = resolveBase(root, ref);
  const files = changedFiles(root, base.sha);
  const key = `${root}\0${base.sha}`;
  if (cached?.key !== key) cached = { key, analysis: withVersion(root, base.sha, (folder) => analyzeJs(folder, walk(folder), Date.now())) };
  return { base, files, ...diffGraphs(cached.analysis, head, files) };
}
