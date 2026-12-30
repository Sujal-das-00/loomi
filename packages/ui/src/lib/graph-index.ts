import type { CodeGraph, GraphEdge, GraphNode } from '@loomi/analyzer/schema';

/** Edges that mean "this runs that", as opposed to route wiring and nesting. */
const FLOWS = new Set(['calls', 'reads_db', 'writes_db', 'data_flow', 'uses_state']);
const HELPER_CALLERS = 6;

/** Where someone comes in: a request to the server, or a page in the browser. */
export const isEntry = (n: GraphNode | undefined) => n?.type === 'endpoint' || n?.type === 'page';
/** Expanding past these would tell another story: the server's side, or whoever fills the state. */
const isEdgeOfView = (n: GraphNode | undefined) => isEntry(n) || n?.type === 'state';
export const isCode = (n: GraphNode) => n.type === 'function' || n.type === 'service' || n.type === 'middleware';
/** Has a body whose control flow can be drawn. */
export const hasBody = (n: GraphNode) => isCode(n) && n.metadata.role !== 'module' && n.metadata.role !== 'external';

/** The function whose internals a card leads to: itself, or the handler behind an endpoint. */
export function bodyBehind(index: GraphIndex, id: string | undefined): GraphNode | undefined {
  const node = id ? index.nodes.get(id) : undefined;
  if (!node) return undefined;
  if (node.type === 'loop') return index.nodes.get(node.metadata.parentId!);
  if (isEntry(node)) return bodyBehind(index, node.metadata.chain?.at(-1));
  return hasBody(node) ? node : undefined;
}

export interface GraphIndex {
  graph: CodeGraph;
  nodes: Map<string, GraphNode>;
  out: Map<string, GraphEdge[]>;
  in: Map<string, GraphEdge[]>;
  endpoints: GraphNode[];
  pages: GraphNode[];
  /** Endpoints and pages. */
  entries: GraphNode[];
  functions: GraphNode[];
  components: GraphNode[];
  loops: GraphNode[];
  /** Small shared helpers (`sendJson`, `notFound`) that would clutter every view. */
  helpers: Set<string>;
  /** Endpoints and pages that run a function directly, as handler, middleware, layout and so on, by function id. */
  servedBy: Map<string, string[]>;
  /** Pages whose routes a component holds, by component id. */
  holds: Map<string, string[]>;
  /** Warnings on everything an endpoint or page can reach. */
  pathRisks: Map<string, number>;
}

function group(edges: GraphEdge[], key: 'source' | 'target') {
  const map = new Map<string, GraphEdge[]>();
  for (const e of edges) {
    const list = map.get(e[key]);
    if (list) list.push(e);
    else map.set(e[key], [e]);
  }
  return map;
}

export function buildIndex(graph: CodeGraph): GraphIndex {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]));
  const flows = graph.edges.filter((e) => FLOWS.has(e.type));
  const out = group(flows, 'source');
  const incoming = group(flows, 'target');
  const helpers = new Set(
    graph.nodes
      .filter(
        (n) =>
          isCode(n) &&
          !n.metadata.riskFlags.length &&
          (incoming.get(n.id)?.length ?? 0) >= HELPER_CALLERS &&
          (out.get(n.id) ?? []).every((e) => e.type === 'calls' && !out.get(e.target)?.length),
      )
      .map((n) => n.id),
  );
  const endpoints = graph.nodes.filter((n) => n.type === 'endpoint');
  const pages = graph.nodes.filter((n) => n.type === 'page');
  const entries = [...pages, ...endpoints];
  const index: GraphIndex = {
    graph,
    nodes,
    out,
    in: incoming,
    endpoints,
    pages,
    entries,
    functions: graph.nodes.filter(isCode),
    components: graph.nodes.filter((n) => n.metadata.role === 'component'),
    loops: graph.nodes.filter((n) => n.type === 'loop'),
    helpers,
    servedBy: new Map(),
    holds: new Map(),
    pathRisks: new Map(),
  };
  for (const p of pages) if (p.metadata.shell) index.holds.set(p.metadata.shell, [...(index.holds.get(p.metadata.shell) ?? []), p.id]);
  for (const e of entries) for (const id of new Set([...(e.metadata.chain ?? []), ...(e.metadata.errorHandlers ?? [])])) index.servedBy.set(id, [...(index.servedBy.get(id) ?? []), e.id]);
  for (const e of entries) {
    let count = 0;
    for (const id of reachable(index, e.metadata.chain ?? [])) count += nodes.get(id)?.metadata.risks?.length ?? 0;
    if (count) index.pathRisks.set(e.id, count);
  }
  return index;
}

function reachable(index: GraphIndex, start: string[]): Set<string> {
  const seen = new Set(start);
  const queue = [...start];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    for (const e of index.out.get(id) ?? []) {
      if (seen.has(e.target) || isEdgeOfView(index.nodes.get(e.target))) continue;
      seen.add(e.target);
      queue.push(e.target);
    }
  }
  return seen;
}

export interface Scope {
  ids: string[];
  edges: GraphEdge[];
  /** Neighbours left out to keep the canvas readable. */
  hidden: number;
}

const CAP = 26;

/** Breadth-first, so the nearest nodes survive when the cap is hit. */
function spread(index: GraphIndex, start: string[], depth: number, showAll: boolean, ids: Set<string>) {
  const skipped = new Set<string>();
  const edges: GraphEdge[] = [];
  let layer = start;
  for (let d = 0; d < depth && layer.length; d++) {
    const next: string[] = [];
    for (const id of layer) {
      for (const e of index.out.get(id) ?? []) {
        if (e.target === id) continue;
        if (!ids.has(e.target)) {
          if (!showAll && (index.helpers.has(e.target) || ids.size >= CAP)) {
            skipped.add(e.target);
            continue;
          }
          ids.add(e.target);
          if (!isEdgeOfView(index.nodes.get(e.target))) next.push(e.target);
        }
        edges.push(e);
      }
    }
    layer = next;
  }
  return { skipped, edges };
}

/** One request from the route to the data it touches, or one page from its layout to the requests it makes. */
export function endpointScope(index: GraphIndex, endpointId: string, showAll: boolean): Scope {
  const chain = index.nodes.get(endpointId)?.metadata.chain ?? [];
  const ids = new Set([endpointId, ...chain]);
  const wiring = index.graph.edges.filter((e) => e.metadata?.endpointId === endpointId);
  const { skipped, edges } = spread(index, chain.slice(-1), 6, showAll, ids);
  return { ids: [...ids], edges: [...wiring, ...edges], hidden: skipped.size };
}

/** A function with its direct callers and two levels of what it calls. */
export function functionScope(index: GraphIndex, id: string, showAll: boolean): Scope {
  const ids = new Set([id]);
  const callers = index.in.get(id) ?? [];
  const callerLimit = showAll ? Infinity : 10;
  const edges: GraphEdge[] = [];
  const skipped = new Set<string>();
  for (const e of callers) {
    if (e.source === id) continue;
    if (!ids.has(e.source) && ids.size > callerLimit) skipped.add(e.source);
    else {
      ids.add(e.source);
      edges.push(e);
    }
  }
  // Drawn straight to what it shows or runs, whatever layout or middleware comes first.
  for (const entry of index.servedBy.get(id) ?? []) {
    if (index.nodes.get(entry)?.metadata.chain?.at(-1) !== id) continue;
    const e: GraphEdge = { id: `serves:${entry}:${id}`, source: entry, target: id, type: 'routes_to', label: index.nodes.get(entry)?.type === 'page' ? 'shows' : '' };
    if (ids.size > callerLimit && !showAll) skipped.add(entry);
    else {
      ids.add(entry);
      edges.push(e);
    }
  }
  for (const e of index.graph.edges) {
    if (e.type === 'routes_to' && e.target === id && e.metadata?.endpointId === e.source && !ids.has(e.source)) {
      if (ids.size > callerLimit && !showAll) skipped.add(e.source);
      else {
        ids.add(e.source);
        edges.push(e);
      }
    }
    // A factory such as createStaffController() is best explained by what it builds.
    if (e.type === 'contains' && e.source === id && index.nodes.get(e.target)?.type !== 'loop' && ids.size < CAP && !index.out.get(id)?.some((x) => x.target === e.target)) {
      ids.add(e.target);
      edges.push(e);
    }
  }
  const below = spread(index, [id], 2, showAll, ids);
  const seen = new Set<string>();
  const all = [...edges, ...below.edges].filter((e) => !seen.has(e.id) && seen.add(e.id));
  for (const s of below.skipped) skipped.add(s);
  return { ids: [...ids], edges: all, hidden: skipped.size };
}

export interface Impact {
  pages: GraphNode[];
  endpoints: GraphNode[];
  functions: GraphNode[];
  /** Reached only through a call that was matched by name. */
  possible: Set<string>;
}

/** Everything that uses a node, one step up: callers, and the endpoints or pages it serves. */
function dependents(index: GraphIndex, id: string): GraphEdge[] {
  const routes = (index.servedBy.get(id) ?? []).map((e): GraphEdge => ({ id: `serves:${e}:${id}`, source: e, target: id, type: 'routes_to', label: '' }));
  // What surrounds the routes can affect every page, though most changes there will not.
  const held = (index.holds.get(id) ?? []).map((p): GraphEdge => ({ id: `holds:${p}:${id}`, source: p, target: id, type: 'routes_to', label: '', metadata: { inferred: true } }));
  return [...routes, ...held, ...(index.in.get(id) ?? []).filter((e) => e.source !== id)];
}

/** A changed factory changes the functions it builds. */
const built = (index: GraphIndex, id: string) =>
  index.graph.edges.filter((e) => e.type === 'contains' && e.source === id && index.nodes.get(e.target)?.type !== 'loop');

/** Everything that could behave differently when these nodes change. */
export function impactOf(index: GraphIndex, start: string[]): Impact {
  const climb = (sureOnly: boolean) => {
    const seen = new Set([...start, ...start.flatMap((id) => built(index, id).map((e) => e.target))]);
    const queue = [...seen];
    for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
      for (const e of dependents(index, id)) {
        if (seen.has(e.source) || (sureOnly && e.metadata?.inferred)) continue;
        seen.add(e.source);
        queue.push(e.source);
      }
    }
    for (const id of start) seen.delete(id);
    return seen;
  };
  const sure = climb(true);
  const nodes = [...climb(false)].map((id) => index.nodes.get(id)).filter((n): n is GraphNode => !!n);
  const order = (a: GraphNode, b: GraphNode) => Number(!sure.has(a.id)) - Number(!sure.has(b.id)) || a.label.localeCompare(b.label);
  return {
    pages: nodes.filter((n) => n.type === 'page').sort(order),
    endpoints: nodes.filter((n) => n.type === 'endpoint').sort(order),
    functions: nodes.filter(isCode).sort(order),
    possible: new Set(nodes.filter((n) => !sure.has(n.id)).map((n) => n.id)),
  };
}

/** The same answer as a drawing, nearest first. */
export function impactScope(index: GraphIndex, id: string, showAll: boolean): Scope {
  const ids = new Set([id]);
  const edges: GraphEdge[] = [];
  const skipped = new Set<string>();
  let layer = [id];
  for (const e of built(index, id)) {
    if (!showAll && ids.size >= CAP) break;
    ids.add(e.target);
    layer.push(e.target);
    edges.push(e);
  }
  while (layer.length) {
    const next: string[] = [];
    for (const from of layer) {
      for (const e of dependents(index, from)) {
        if (!ids.has(e.source)) {
          if (!showAll && ids.size >= CAP) {
            skipped.add(e.source);
            continue;
          }
          ids.add(e.source);
          next.push(e.source);
        }
        edges.push(e);
      }
    }
    layer = next;
  }
  if (!skipped.size) return { ids: [...ids], edges, hidden: 0 };
  const { pages, endpoints, functions } = impactOf(index, [id]);
  return { ids: [...ids], edges, hidden: [...pages, ...endpoints, ...functions].filter((n) => !ids.has(n.id)).length };
}

/** Where to start when a folder has no endpoints: the function that explains the most. */
export function defaultFunction(index: GraphIndex): string | undefined {
  let best: string | undefined;
  let bestScore = -1;
  for (const n of index.functions) {
    const calls = new Set((index.out.get(n.id) ?? []).map((e) => e.target)).size;
    const score = Math.min(calls, 12) * 2 + (n.metadata.role === 'module' ? 4 : 0) - (calls > 20 ? calls - 20 : 0);
    if (score > bestScore) {
      best = n.id;
      bestScore = score;
    }
  }
  return best;
}

/** The endpoint or page that shows the most when opened first: a full path, preferably a write. */
export function defaultEntry(index: GraphIndex): string | undefined {
  const list = index.pages.length >= index.endpoints.length ? index.pages : index.endpoints;
  const score = (n: GraphNode) => {
    const scope = endpointScope(index, n.id, false);
    const db = scope.edges.some((e) => e.type === 'writes_db' || e.type === 'data_flow') ? 6 : 0;
    return Math.min(scope.ids.length, 12) + db - Math.max(0, scope.ids.length - 18);
  };
  let best: string | undefined;
  let bestScore = -Infinity;
  for (const e of list.slice(0, 200)) {
    const s = score(e);
    if (s > bestScore) {
      best = e.id;
      bestScore = s;
    }
  }
  return best;
}

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`;

/** `3 pages, 1 endpoint`, leaving out what the project does not have. */
export function reachOf(index: GraphIndex, pages: number, endpoints: number): string {
  const parts = [index.pages.length ? plural(pages, 'page') : '', index.endpoints.length || !index.pages.length ? plural(endpoints, 'endpoint') : ''];
  // Zero is worth saying once, not twice.
  const told = pages + endpoints ? parts.filter((p) => p && !p.startsWith('0 ')) : parts.filter(Boolean).slice(0, 1);
  return told.join(', ');
}

/** What to call the things people come in through, for this project. */
export const entryNoun = (index: GraphIndex) =>
  !index.pages.length ? { one: 'endpoint', many: 'endpoints' } : index.endpoints.length ? { one: 'page or endpoint', many: 'pages and endpoints' } : { one: 'page', many: 'pages' };
