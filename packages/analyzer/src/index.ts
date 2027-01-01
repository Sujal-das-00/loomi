import fs from 'node:fs';
import path from 'node:path';
import { diffGraphs } from './diff.js';
import { changedFiles, gitBranch, resolveBase, withVersion } from './git.js';
import { analyzeJs } from './js/analyze.js';
import { analyzePython } from './python/analyze.js';
import type { Analysis, Review } from './schema.js';
import { walk } from './walk.js';

export * from './schema.js';
export { gitInfo } from './git.js';

function mergeAnalyses(js: Analysis, py: Analysis, started: number): Analysis {
  const { graph: jg } = js;
  const { graph: pg } = py;
  const nodes = [...jg.nodes, ...pg.nodes];
  const edges = [...jg.edges, ...pg.edges];
  return {
    graph: {
      ...jg,
      nodes,
      edges,
      stats: {
        files: jg.stats.files + pg.stats.files,
        functions: jg.stats.functions + pg.stats.functions,
        endpoints: jg.stats.endpoints + pg.stats.endpoints,
        pages: jg.stats.pages + pg.stats.pages,
        components: jg.stats.components + pg.stats.components,
        loops: jg.stats.loops + pg.stats.loops,
        risks: {
          N_PLUS_ONE_LOOP: jg.stats.risks.N_PLUS_ONE_LOOP + pg.stats.risks.N_PLUS_ONE_LOOP,
          DEAD_FUNCTION: jg.stats.risks.DEAD_FUNCTION + pg.stats.risks.DEAD_FUNCTION,
          UNHANDLED_ASYNC: jg.stats.risks.UNHANDLED_ASYNC + pg.stats.risks.UNHANDLED_ASYNC,
        },
        durationMs: Date.now() - started,
      },
      notices: [...new Set([...jg.notices, ...pg.notices])],
    },
    flow: (id) => js.flow(id) ?? py.flow(id),
    source: (filePath) => js.source(filePath) ?? py.source(filePath),
  };
}

function analyzeFolder(root: string, started: number): Analysis {
  const walked = walk(root);
  if (walked.pyCode.size === 0) return analyzeJs(root, walked, started);
  if (walked.code.size === 0) return analyzePython(root, walked, started);
  return mergeAnalyses(analyzeJs(root, walked, started), analyzePython(root, walked, started), started);
}

/**
 * Maps one folder using all registered language front ends (JS/TS and Python).
 */
export function analyze(folder: string): Analysis {
  const started = Date.now();
  const root = fs.realpathSync(path.resolve(folder));
  if (!fs.statSync(root).isDirectory()) throw new Error(`Not a folder: ${root}`);
  const analysis = analyzeFolder(root, started);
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
  if (cached?.key !== key) cached = { key, analysis: withVersion(root, base.sha, (folder) => analyzeFolder(folder, Date.now())) };
  return { base, files, ...diffGraphs(cached.analysis, head, files) };
}
