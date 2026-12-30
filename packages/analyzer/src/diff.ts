import type { Analysis, ChangedFile, ChangedRisk, CodeGraph, GraphDiff, GraphNode } from './schema.js';
import { compareSteps } from './steps.js';

const isFunction = (n: GraphNode) =>
  (n.type === 'function' || n.type === 'service' || n.type === 'middleware') && n.metadata.role !== 'module' && n.metadata.role !== 'external';

const isEntry = (n: GraphNode) => n.type === 'endpoint' || n.type === 'page';

/** Finds the innermost function around a line. */
function owners(graph: CodeGraph) {
  const byFile = new Map<string, GraphNode[]>();
  for (const n of graph.nodes) {
    if (!isFunction(n)) continue;
    const list = byFile.get(n.filePath);
    if (list) list.push(n);
    else byFile.set(n.filePath, [n]);
  }
  for (const list of byFile.values()) list.sort((a, b) => a.endLine - a.startLine - (b.endLine - b.startLine));
  return (file: string, line: number) => byFile.get(file)?.find((n) => n.startLine <= line && line <= n.endLine);
}

/**
 * What a change means for the map. Works on two graphs and a line diff, so it does not care
 * which language they came from. Ids are built from names, which is what makes them comparable.
 */
export function diffGraphs(base: Analysis, head: Analysis, files: ChangedFile[]): GraphDiff {
  const renamed = new Map(files.filter((f) => f.oldPath).map((f) => [f.oldPath!, f.path]));
  /** The id a node from the old graph has today, if it still exists. */
  const now = (id: string) => {
    const hash = id.indexOf('#');
    const to = hash > 0 ? renamed.get(id.slice(0, hash)) : undefined;
    return to ? to + id.slice(hash) : id;
  };
  // Names can depend on other files (an inline handler is named after its full route), and some
  // files are on disk but not in git. Only files that git says changed may gain or lose anything.
  const edited = new Set(files.flatMap((f) => [f.path, f.oldPath ?? f.path]));
  const comparable = (n: GraphNode) => edited.has(n.filePath) || (base.source(n.filePath) !== null && head.source(n.filePath) !== null);
  const before = new Map(base.graph.nodes.map((n) => [now(n.id), n]));
  const after = new Map(head.graph.nodes.map((n) => [n.id, n]));

  // ---- Functions
  const touched = new Set<string>();
  const ownerNow = owners(head.graph);
  const ownerThen = owners(base.graph);
  for (const file of files) {
    const oldPath = file.oldPath ?? file.path;
    const mapped = head.source(file.path) !== null || base.source(oldPath) !== null;
    for (const line of file.hunks.flatMap((h) => h.lines)) {
      if (line.kind === 'same' || !line.text.trim()) continue;
      const owner = line.kind === 'add' ? ownerNow(file.path, line.new!) : ownerThen(oldPath, line.old!);
      if (owner) touched.add(line.kind === 'add' ? owner.id : now(owner.id));
      else if (mapped) file.topLevel = true;
    }
  }
  const functions: GraphDiff['functions'] = [];
  const add = (n: GraphNode, id: string, change: 'added' | 'changed' | 'removed') => {
    const flow = change === 'removed' ? null : head.flow(id);
    const old = before.get(id);
    const steps = flow ? compareSteps(old ? base.flow(old.id) : null, flow) : undefined;
    functions.push({ id, label: n.label, type: n.type, filePath: n.filePath, startLine: n.startLine, change, steps });
  };
  for (const [id, n] of after) if (isFunction(n) && edited.has(n.filePath) && (!before.has(id) || touched.has(id))) add(n, id, before.has(id) ? 'changed' : 'added');
  for (const [id, n] of before) if (isFunction(n) && edited.has(n.filePath) && !after.has(id)) add(n, id, 'removed');

  // ---- Endpoints and pages
  const endpoints: GraphDiff['endpoints'] = [];
  const stepsBefore = steps(base.graph, now);
  const stepsAfter = steps(head.graph);
  for (const [id, n] of after) {
    if (!isEntry(n) || !comparable(n)) continue;
    const old = before.get(id);
    if (!old) {
      endpoints.push({ id, type: n.type, label: n.label, filePath: n.filePath, change: 'added', gained: [], lost: [] });
      continue;
    }
    const was = stepsBefore(old);
    const is = stepsAfter(n);
    const gained = is.filter((s) => !was.some((w) => w.key === s.key)).map((s) => s.name);
    const lost = was.filter((w) => !is.some((s) => s.key === w.key)).map((w) => w.name);
    if (gained.length || lost.length) endpoints.push({ id, type: n.type, label: n.label, filePath: n.filePath, change: 'rewired', gained, lost });
  }
  for (const [id, n] of before) if (isEntry(n) && comparable(n) && !after.has(id)) endpoints.push({ id, type: n.type, label: n.label, filePath: n.filePath, change: 'removed', gained: [], lost: [] });

  return { functions, endpoints, risks: riskChanges(before, after).filter((r, _, all) => {
      const node = (r.change === 'new' ? after : before).get(r.nodeId)!;
      if (!comparable(node)) return false;
      // The same warning under a new name is not news.
      return edited.has(r.filePath) || !all.some((x) => x.change !== r.change && x.filePath === r.filePath && x.risk.code === r.risk.code && x.risk.message === r.risk.message && x.risk.startLine === r.risk.startLine);
    }) };
}

/** Middleware as written, so `requireRole('admin')` and `requireRole('user')` differ, then the handler. */
function steps(graph: CodeGraph, now: (id: string) => string = (id) => id) {
  const labels = new Map(graph.nodes.map((n) => [n.id, n.label]));
  return (endpoint: GraphNode) => {
    const handler = endpoint.metadata.chain?.at(-1);
    return [
      ...(endpoint.metadata.steps ?? []).map((name) => ({ key: name, name })),
      ...(handler ? [{ key: `handler:${now(handler)}`, name: labels.get(handler) ?? handler }] : []),
    ];
  };
}

function riskChanges(before: Map<string, GraphNode>, after: Map<string, GraphNode>): ChangedRisk[] {
  const collect = (nodes: Map<string, GraphNode>, change: ChangedRisk['change']) => {
    const found = new Map<string, ChangedRisk>();
    for (const [id, n] of nodes) {
      if (n.type === 'loop' || isEntry(n)) continue; // Their function carries the same warning.
      const seen = new Map<string, number>();
      for (const risk of n.metadata.risks ?? []) {
        const name = `${id}\0${risk.code}\0${risk.message}`;
        const nth = (seen.get(name) ?? 0) + 1;
        seen.set(name, nth);
        found.set(`${name}\0${nth}`, { nodeId: id, label: n.label, filePath: n.filePath, risk, change });
      }
    }
    return found;
  };
  const old = collect(before, 'fixed');
  const current = collect(after, 'new');
  return [...[...current].filter(([k]) => !old.has(k)), ...[...old].filter(([k]) => !current.has(k))].map(([, r]) => r);
}
