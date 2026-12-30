import path from 'node:path';
import { ts } from 'ts-morph';
import {
  SCHEMA_VERSION,
  type Analysis,
  type CallSite,
  type CodeGraph,
  type FlowGraph,
  type GraphEdge,
  type GraphNode,
  type NodeType,
  type Risk,
  type RiskCode,
} from '../schema.js';
import type { WalkResult } from '../walk.js';
import { Bodies, type LoopInfo } from './body.js';
import { clip, describeArgs, describeInputs, describeReturns, flat, paramsOf, returnTypeOf } from './describe.js';
import { Effects, type Effect } from './effects.js';
import { buildFlow } from './flow.js';
import { createJsProgram } from './program.js';
import { deadFunctions, nPlusOne, unhandledAsync } from './risks.js';
import { Contexts, hasJsx, hooksOf, Pages, propsOf, type Context } from './react.js';
import { covers, Routes, type Route, type Stop } from './routes.js';
import { isInlineFunction, isTestFile, skipOuter, Units, type Unit } from './units.js';

const lineOf = (node: ts.Node, end = false) =>
  node.getSourceFile().getLineAndCharacterOfPosition(end ? node.end : node.getStart()).line + 1;

function roleOf(unit: Unit, isMiddleware: boolean, isShown: boolean): string {
  if (!unit.fn) return 'module';
  if (isMiddleware) return 'middleware';
  const where = `${unit.rel} ${unit.name}`;
  if (/^use[A-Z]/.test(unit.simpleName)) return 'hook';
  if (isShown || (/^[A-Z]/.test(unit.simpleName) && (/\.[jt]sx$/.test(unit.rel) || (/\.js$/.test(unit.rel) && hasJsx(unit.fn))))) return 'component';
  if (/controllers?\b|Controller/.test(where)) return 'controller';
  if (/repositor|\bdao\b|\bmodels?\b|\bqueries\b/i.test(where)) return 'repository';
  if (/services?\b|Service|use-?cases?/i.test(where)) return 'service';
  if (/middlewares?\b/i.test(unit.rel)) return 'middleware';
  if (/(?:^|\/)(?:utils?|helpers?|lib)\//.test(unit.rel)) return 'utility';
  return 'function';
}

export function analyzeJs(root: string, walked: WalkResult, started: number): Analysis {
  const program = createJsProgram(root, walked);
  const units = new Units(program, root);
  const routes = new Routes(program, units, describeArgs);
  const effects = new Effects(units);
  const pages = new Pages(program, units, root);
  const contexts = new Contexts(program, units);
  const bodies = new Bodies(units, effects, routes, pages, contexts);

  for (const unit of [...units.all]) if (!unit.isTest) bodies.walk(unit, unit.fn!);
  for (const file of program.files) {
    const rel = units.rel(file.fileName);
    if (isTestFile(rel)) continue;
    const name = path.basename(file.fileName);
    const module = units.add(
      { name: '(module)', simpleName: '', file: file.fileName, fn: null, range: file, exported: false, async: false, owner: 'none', isDefault: false },
      [],
    );
    bodies.walk(module, file);
    module.name = name;
  }

  bodies.unwrapHelpers();

  const loopRisks = nPlusOne(bodies);
  const asyncRisks = unhandledAsync(routes.routes, units, program);
  const dead = deadFunctions(units, program, routes.routes, routes.mountedUnits, walked.templates);

  // ---- Nodes ------------------------------------------------------------------------

  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const middleware = new Set<Unit>();
  for (const r of routes.routes) for (const s of r.middleware) if (s.unit) middleware.add(s.unit);
  const handlers = new Set(routes.routes.map((r) => r.handler?.unit));

  /** Used as `<Name>` or shown by a route, whatever the function is called. */
  const shown = new Set([...pages.pages.flatMap((p) => p.chain), ...bodies.calls.filter((c) => c.via === 'render').map((c) => c.to)]);

  const flags = (risks: Risk[]): RiskCode[] => [...new Set(risks.map((r) => r.code))];
  const addEdge = (
    source: string,
    target: string,
    type: GraphEdge['type'],
    label: string,
    metadata: NonNullable<GraphEdge['metadata']> = {},
  ) => {
    const id = `${source}→${target}:${type}${metadata.endpointId ? `@${metadata.endpointId}` : ''}`;
    const known = edges.get(id);
    if (!known) {
      edges.set(id, { id, source, target, type, label, metadata: { ...metadata, count: 1 } });
      return;
    }
    known.metadata!.count!++;
    if (!known.label) known.label = label;
    // One function can read and write the same address: `GET, POST`.
    else if (type === 'data_flow' && label && !known.label.split(', ').includes(label)) known.label += `, ${label}`;
    if (!metadata.inferred) delete known.metadata!.inferred;
  };
  const siteOf = (node: ts.Node): CallSite => ({
    filePath: units.rel(node.getSourceFile().fileName),
    line: lineOf(node),
    endLine: lineOf(node, true),
    text: clip(flat(node.getText()), 120),
  });

  const significant = new Set(bodies.loops.filter((l) => l.significant || loopRisks.has(l)));
  const loopsOf = new Map<Unit, LoopInfo[]>();
  for (const l of significant) loopsOf.set(l.unit, [...(loopsOf.get(l.unit) ?? []), l]);
  const activeModules = new Set<Unit>();
  for (const c of bodies.calls) if (!c.from.fn) activeModules.add(c.from);
  for (const e of bodies.effects) if (!e.from.fn) activeModules.add(e.from);

  const unitRisks = new Map<Unit, Risk[]>();
  for (const unit of units.all) {
    if (unit.isTest || (!unit.fn && !activeModules.has(unit) && !loopsOf.has(unit))) continue;
    const role = roleOf(unit, middleware.has(unit), shown.has(unit));
    const hooks = unit.fn && (role === 'component' || role === 'hook') ? hooksOf(unit.fn) : undefined;
    const type: NodeType =
      role === 'middleware' ? 'middleware' : role === 'service' || role === 'repository' ? 'service' : 'function';
    const risks: Risk[] = [
      ...(loopsOf.get(unit) ?? []).flatMap((l) => loopRisks.get(l) ?? []),
      ...(asyncRisks.get(unit) ?? []),
    ];
    const startLine = lineOf(unit.range);
    const endLine = lineOf(unit.range, true);
    if (dead.has(unit)) {
      risks.push({ code: 'DEAD_FUNCTION', message: 'Nothing in this folder calls or refers to this function.', startLine, endLine });
    }
    unitRisks.set(unit, risks);
    nodes.set(unit.id, {
      id: unit.id,
      type,
      label: unit.name,
      filePath: unit.rel,
      startLine,
      endLine,
      metadata: {
        role,
        async: unit.async,
        exported: unit.exported,
        params: unit.fn ? paramsOf(unit.fn) : [],
        returnType: unit.fn ? returnTypeOf(unit.fn) : undefined,
        inputs: unit.fn && (handlers.has(unit) || middleware.has(unit)) ? describeInputs(unit.fn) : undefined,
        returns: unit.fn ? describeReturns(unit.fn) : undefined,
        props: role === 'component' ? propsOf(unit.fn!) : undefined,
        state: hooks?.state.length ? hooks.state : undefined,
        effects: hooks?.effects.length ? hooks.effects : undefined,
        riskFlags: flags(risks),
        risks,
      },
    });
  }

  for (const loop of significant) {
    const risks = loopRisks.get(loop) ?? [];
    nodes.set(loop.id, {
      id: loop.id,
      type: 'loop',
      label: loop.label,
      filePath: loop.unit.rel,
      startLine: lineOf(loop.node),
      endLine: lineOf(loop.node, true),
      metadata: { parentId: loop.unit.id, loopKind: loop.kind, riskFlags: flags(risks), risks },
    });
    addEdge(loop.unit.id, loop.id, 'contains', '');
  }

  for (const unit of units.all) {
    if (unit.parent && nodes.has(unit.id) && nodes.has(unit.parent.id)) addEdge(unit.parent.id, unit.id, 'contains', '');
  }
  for (const c of bodies.calls) {
    if (!nodes.has(c.to.id) || !nodes.has(c.from.id)) continue;
    addEdge(c.from.id, c.to.id, 'calls', c.args, { inferred: c.inferred || undefined, line: lineOf(c.node) });
  }

  // ---- Endpoints -----------------------------------------------------------------------

  const stopNode = (stop: Stop, type: NodeType): string => {
    if (stop.unit) return stop.unit.id;
    const rel = units.rel(stop.node.getSourceFile().fileName);
    const id = `${rel}#~${stop.label}`;
    if (!nodes.has(id)) {
      nodes.set(id, {
        id,
        type,
        label: stop.label,
        filePath: rel,
        startLine: lineOf(stop.node),
        endLine: lineOf(stop.node, true),
        metadata: { role: 'external', riskFlags: [] },
      });
    }
    return id;
  };

  const endpoints: { node: GraphNode; route: Route }[] = [];
  for (const route of routes.routes) {
    let id = `endpoint:${route.method} ${route.path}`;
    for (let i = 2; nodes.has(id); i++) id = `endpoint:${route.method} ${route.path} (${i})`;
    const drawn = route.middleware.filter((s) => !s.global);
    const chain: { id: string; label: string }[] = [];
    for (const stop of drawn) {
      const stopId = stopNode(stop, 'middleware');
      if (!chain.some((c) => c.id === stopId)) chain.push({ id: stopId, label: stop.args });
    }
    const handler = route.handler;
    if (handler) {
      const inputs = handler.unit?.fn ? describeInputs(handler.unit.fn) : [];
      const handlerId = stopNode(handler, 'function');
      if (!chain.some((c) => c.id === handlerId)) {
        chain.push({ id: handlerId, label: inputs.slice(0, 2).join(', ') + (inputs.length > 2 ? ', …' : '') });
      }
    }
    const node: GraphNode = {
      id,
      type: 'endpoint',
      label: `${route.method} ${route.path}`,
      filePath: units.rel(route.node.getSourceFile().fileName),
      startLine: lineOf(route.node),
      endLine: lineOf(route.node, true),
      metadata: {
        httpMethod: route.method,
        route: route.path,
        framework: route.framework,
        chain: chain.map((c) => c.id),
        steps: route.middleware.map((s) => (isInlineFunction(skipOuter(s.node as ts.Expression)) ? s.label : clip(flat(s.node.getText()), 100))),
        errorHandlers: [...new Set(routes.errorHandlers.filter((h) => covers(h.path, route.path)).map((h) => h.unit.id))],
        globalMiddleware: route.middleware.filter((s) => s.global).map((s) => s.label),
        inputs: handler?.unit?.fn ? describeInputs(handler.unit.fn) : [],
        returns: handler?.unit?.fn ? describeReturns(handler.unit.fn) : [],
        params: [...route.path.matchAll(/[:*](\w+)/g)].map((m) => m[1]!),
        riskFlags: [],
      },
    };
    nodes.set(id, node);
    endpoints.push({ node, route });
    let previous = id;
    for (const c of chain) {
      addEdge(previous, c.id, 'routes_to', c.label, { endpointId: id });
      previous = c.id;
    }
  }

  // ---- Pages --------------------------------------------------------------------------------

  const appOf = (node: ts.Node) => units.rel(program.packageOf(node.getSourceFile().fileName)?.dir ?? root);
  const severalApps = new Set(pages.pages.map((p) => appOf(p.node))).size > 1;
  for (const page of pages.pages) {
    const home = appOf(page.node);
    const app = severalApps ? home || '.' : undefined;
    // Always with its folder, so adding a second app does not rename the pages of the first.
    const name = `page:${home ? `${home} ` : ''}${page.path}`;
    let id = name;
    for (let i = 2; nodes.has(id); i++) id = `${name} (${i})`;
    const chain = page.chain.map((u) => u.id).filter((u) => nodes.has(u));
    nodes.set(id, {
      id,
      type: 'page',
      label: page.path,
      filePath: units.rel(page.node.getSourceFile().fileName),
      startLine: lineOf(page.node),
      endLine: lineOf(page.node, true),
      metadata: {
        route: page.path,
        framework: page.framework,
        app,
        chain,
        steps: page.chain.slice(0, -1).map((u) => u.name),
        shell: page.shell && nodes.has(page.shell.id) ? page.shell.id : undefined,
        params: [...page.path.matchAll(/[:*](\w+)/g)].map((m) => m[1]!),
        riskFlags: [],
      },
    });
    let previous = id;
    for (const [i, c] of chain.entries()) {
      addEdge(previous, c, 'routes_to', i < chain.length - 1 ? 'layout' : 'shows', { endpointId: id });
      previous = c;
    }
  }

  // ---- Shared state -------------------------------------------------------------------------

  const contextNode = (context: Context): string => {
    const rel = units.rel(context.decl.getSourceFile().fileName);
    const id = `state:${rel}#${context.name}`;
    if (!nodes.has(id)) {
      nodes.set(id, {
        id,
        type: 'state',
        label: context.name,
        filePath: rel,
        startLine: lineOf(context.decl),
        endLine: lineOf(context.decl, true),
        metadata: { role: 'React context', riskFlags: [], callSites: [] },
      });
    }
    return id;
  };
  for (const context of contexts.all) {
    const id = contextNode(context);
    for (const p of context.providers) if (p.unit && nodes.has(p.unit.id)) addEdge(id, p.unit.id, 'uses_state', 'provided by', { line: lineOf(p.node) });
  }
  for (const { from, context, node } of bodies.contextReads) {
    if (!nodes.has(from.id)) continue;
    const id = contextNode(context);
    nodes.get(id)!.metadata.callSites!.push(siteOf(node));
    addEdge(from.id, id, 'uses_state', 'reads', { line: lineOf(node) });
  }

  // ---- Databases and outside services ---------------------------------------------------

  /** A frontend `fetch('/api/orders')` that hits an endpoint in this same folder. */
  const ownEndpoint = (effect: Effect): GraphNode | undefined => {
    const url = effect.kind === 'external_api' ? effect.path : undefined;
    if (!url || url === '/') return undefined;
    // A proxy in front of the server may take `/api` off again.
    return endpointFor(url, effect) ?? (url.startsWith('/api/') ? endpointFor(url.slice(4), effect) : undefined);
  };
  const endpointFor = (url: string, effect: Effect): GraphNode | undefined => {
    const wanted = url.split('/');
    /** How much of the address a route spells out, or -1 when it does not serve it. */
    const fit = (path: string) => {
      const parts = path.split('/');
      // The start may come from a base URL that is only known at runtime.
      const extra = parts.length - wanted.length;
      if (extra < 0 || !/^(?:\/api)?(?:\/v\d+)?$/.test(parts.slice(0, extra + 1).join('/'))) return -1;
      const rest = parts.slice(extra + 1);
      if (!rest.every((p, i) => p === wanted[i + 1] || (p.startsWith(':') && wanted[i + 1] !== ''))) return -1;
      return rest.filter((p, i) => p === wanted[i + 1]).length * 10 - extra + 5;
    };
    const verbFits = (method: string) => method === 'ALL' || (effect.method ? method === effect.method : (effect.op === 'write') === !/^(?:GET|HEAD)$/.test(method));
    let best: { node: GraphNode; score: number } | undefined;
    for (const { node, route } of endpoints) {
      if (!verbFits(route.method)) continue;
      const score = fit(route.path);
      if (score >= 0 && (!best || score > best.score)) best = { node, score };
    }
    return best?.node;
  };

  for (const { from, effect } of bodies.effects) {
    if (!nodes.has(from.id)) continue;
    const site = siteOf(effect.node);
    const own = ownEndpoint(effect);
    if (own) {
      addEdge(from.id, own.id, 'data_flow', effect.method ?? 'HTTP', { line: site.line });
      continue;
    }
    const id = `${effect.kind}:${effect.label.toLowerCase()}`;
    let node = nodes.get(id);
    if (!node) {
      node = {
        id,
        type: effect.kind,
        label: effect.label,
        filePath: site.filePath,
        startLine: site.line,
        endLine: site.endLine,
        metadata: { role: effect.engine, riskFlags: [], callSites: [] },
      };
      nodes.set(id, node);
    }
    node.metadata.callSites!.push(site);
    const type = effect.kind === 'external_api' ? 'data_flow' : effect.op === 'write' ? 'writes_db' : 'reads_db';
    addEdge(from.id, id, type, effect.kind === 'external_api' ? (effect.method ?? 'request') : effect.op, { line: site.line });
  }

  // ---- Result ------------------------------------------------------------------------------

  const list = [...nodes.values()];
  const count = (code: RiskCode, type?: NodeType) =>
    list.filter((n) => (type ? n.type === type : n.type !== 'loop') && n.metadata.riskFlags.includes(code)).length;
  const broken = program.files.filter(
    (f) => (f as ts.SourceFile & { parseDiagnostics?: unknown[] }).parseDiagnostics?.length,
  );
  const notices = [...walked.notices];
  if (broken.length) {
    const names = broken.slice(0, 3).map((f) => units.rel(f.fileName)).join(', ');
    notices.push(`${broken.length} file(s) have syntax errors, so their map may be incomplete: ${names}${broken.length > 3 ? ', …' : ''}`);
  }
  if (routes.dynamic.length) {
    const where = routes.dynamic.slice(0, 3).map((n) => `${units.rel(n.getSourceFile().fileName)}:${lineOf(n)}`).join(', ');
    notices.push(`${routes.dynamic.length} route(s) build their path at runtime and are not listed: ${where}${routes.dynamic.length > 3 ? ', …' : ''}`);
  }
  const graph: CodeGraph = {
    schemaVersion: SCHEMA_VERSION,
    root,
    name: path.basename(root),
    branch: null,
    generatedAt: new Date().toISOString(),
    nodes: list,
    edges: [...edges.values()],
    notices,
    stats: {
      files: program.files.length,
      functions: list.filter((n) => ['function', 'service', 'middleware'].includes(n.type) && n.metadata.role !== 'external' && n.metadata.role !== 'module').length,
      endpoints: endpoints.length,
      pages: pages.pages.length,
      components: list.filter((n) => n.metadata.role === 'component').length,
      loops: significant.size,
      risks: {
        N_PLUS_ONE_LOOP: count('N_PLUS_ONE_LOOP', 'loop'),
        DEAD_FUNCTION: count('DEAD_FUNCTION'),
        UNHANDLED_ASYNC: count('UNHANDLED_ASYNC'),
      },
      durationMs: Date.now() - started,
    },
  };

  const effectAt = new Map(bodies.effects.map((e) => [e.effect.node, e.effect]));
  const callAt = new Map(bodies.calls.filter((c) => c.via === 'call').map((c) => [c.node, c.to]));
  return {
    graph,
    flow(functionId: string): FlowGraph | null {
      const unit = units.get(functionId);
      if (!unit?.fn || unit.isTest) return null;
      return buildFlow(unit, {
        loops: bodies.loopAt,
        loopRisks,
        risks: (unitRisks.get(unit) ?? []).filter((r) => r.code !== 'DEAD_FUNCTION'),
        effectOf: (n) => effectAt.get(n),
        calls: (n) => callAt.get(n),
      });
    },
    source: (filePath) => walked.code.get(path.join(root, filePath)) ?? null,
  };
}
