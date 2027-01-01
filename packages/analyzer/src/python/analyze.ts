import path from 'node:path';
import {
  SCHEMA_VERSION,
  type Analysis,
  type CallSite,
  type CodeGraph,
  type FlowEdge,
  type FlowGraph,
  type FlowNode,
  type GraphEdge,
  type GraphNode,
  type Risk,
  type RiskCode,
} from '../schema.js';
import type { WalkResult } from '../walk.js';
import { parsePythonFiles, type PyCall, type PyFileData, type PyFunction } from './ast.js';

const joinRoutePaths = (prefix: string, routePath: string): string => {
  const segs = [prefix, routePath].flatMap((p) => p.split('/')).filter(Boolean);
  return segs.length ? `/${segs.join('/')}` : '/';
};

const toPosix = (p: string) => p.split(path.sep).join('/');
const isTestPath = (rel: string) => /(?:^|\/)(?:tests?\/|test_[^/]*\.py$|[^/]*_test\.py$|conftest\.py$)/i.test(rel);

function roleOf(rel: string, fn: PyFunction): string {
  const where = `${rel} ${fn.name}`;
  if (/controllers?\b|routers?\b|views?\b/i.test(where)) return 'controller';
  if (/repositor|\bdao\b|\bmodels?\b|\bqueries\b/i.test(where)) return 'repository';
  if (/services?\b|Service|use_?cases?/i.test(where)) return 'service';
  if (/middlewares?\b/i.test(rel)) return 'middleware';
  if (/(?:^|\/)(?:utils?|helpers?|lib)\//.test(rel)) return 'utility';
  return 'function';
}

function moduleNameOf(rel: string): string {
  return rel.replace(/\/__init__\.py$/, '').replace(/\.py$/, '').split('/').join('.');
}

interface IndexedFn {
  id: string;
  file: PyFileData;
  fn: PyFunction;
}

export function analyzePython(root: string, walked: WalkResult, started: number): Analysis {
  const sources = new Map<string, string>();
  const inputs: { path: string; code: string }[] = [];
  for (const [abs, code] of walked.pyCode) {
    const rel = toPosix(path.relative(root, abs));
    sources.set(rel, code);
    inputs.push({ path: rel, code });
  }

  const notices = [...walked.notices];
  const { parsed, pythonMissing, error } = parsePythonFiles(inputs);
  if (pythonMissing) {
    notices.push(`Python 3.9 or later is not installed, so ${inputs.length} Python file(s) were not mapped.`);
    return emptyAnalysis(root, notices, sources, started);
  }
  if (error) {
    notices.push(`Python analysis failed, so ${inputs.length} Python file(s) were skipped: ${error}`);
    return emptyAnalysis(root, notices, sources, started);
  }

  const parseErrors = parsed.filter((f) => f.error);
  if (parseErrors.length) {
    notices.push(`Could not parse ${parseErrors.length} Python file(s): ${parseErrors.slice(0, 3).map((e) => `${e.path} (${e.error})`).join(', ')}`);
  }

  // Index functions by id, file, simpleName, and module name for resolution.
  const allFns: IndexedFn[] = [];
  const fnByFileAndName = new Map<string, IndexedFn>();
  const fnByModule = new Map<string, PyFileData>();
  const referencedEverywhere = new Set<string>();

  const idCounts = new Map<string, number>();
  const allocId = (base: string) => {
    const n = (idCounts.get(base) ?? 0) + 1;
    idCounts.set(base, n);
    return n === 1 ? base : `${base}#${n}`;
  };

  for (const file of parsed) {
    fnByModule.set(moduleNameOf(file.path), file);
    for (const ref of file.referencedNames) referencedEverywhere.add(ref);
    for (const fn of file.functions) {
      const id = allocId(`py:${file.path}:${fn.name}`);
      const indexed: IndexedFn = { id, file, fn };
      allFns.push(indexed);
      fnByFileAndName.set(`${file.path}::${fn.name}`, indexed);
    }
  }

  const resolveImportFile = (fromFile: PyFileData, module: string | null, level: number): PyFileData | null => {
    if (level > 0) {
      const parts = fromFile.path.split('/');
      parts.pop();
      for (let i = 1; i < level; i++) parts.pop();
      const base = [...parts, ...(module ? module.split('.') : [])].join('/');
      return fnByModule.get(base.split('/').join('.')) ?? null;
    }
    if (!module) return null;
    if (fnByModule.has(module)) return fnByModule.get(module)!;
    // Match suffix when project sits inside e.g. src/app/...
    for (const [mod, file] of fnByModule) {
      if (mod.endsWith(`.${module}`) || mod === module) return file;
    }
    return null;
  };

  // Resolve mounted router prefixes (e.g. `app.include_router(router, prefix="/api")`).
  const mountedPrefixes = new Map<string, string>();
  for (const file of parsed) {
    for (const mount of file.routerMounts ?? []) {
      const localKey = `${file.path}::${mount.router}`;
      if (file.routerPrefixes?.[mount.router]) {
        mountedPrefixes.set(localKey, mount.prefix);
        continue;
      }
      // Imported router: `from routers.orders import router [as r]` or `orders.router`
      if (mount.router.includes('.')) {
        const [alias, attr] = mount.router.split('.', 2);
        for (const imp of file.imports) {
          if (imp.alias === alias && attr) {
            const modName = imp.module ? `${imp.module}.${imp.name}` : imp.name;
            const targetFile = resolveImportFile(file, modName, imp.level);
            if (targetFile) mountedPrefixes.set(`${targetFile.path}::${attr}`, mount.prefix);
          }
        }
      } else {
        for (const imp of file.imports) {
          if (imp.alias === mount.router && imp.module !== null) {
            const targetFile = resolveImportFile(file, imp.module, imp.level);
            if (targetFile) mountedPrefixes.set(`${targetFile.path}::${imp.name}`, mount.prefix);
          }
        }
      }
    }
  }

  const resolveCall = (from: IndexedFn, call: PyCall): IndexedFn | null => {
    // Same-class method call: self.foo() / cls.foo()
    if ((call.base === 'self' || call.base === 'cls') && from.fn.className) {
      return fnByFileAndName.get(`${from.file.path}::${from.fn.className}.${call.name}`) ?? null;
    }
    // Same-file top-level call: foo()
    if (!call.base) {
      const local = fnByFileAndName.get(`${from.file.path}::${call.name}`);
      if (local) return local;
      // Imported function: from mod import foo [as bar]
      for (const imp of from.file.imports) {
        if (imp.alias === call.name && imp.module !== null) {
          const targetFile = resolveImportFile(from.file, imp.module, imp.level);
          if (targetFile) {
            return fnByFileAndName.get(`${targetFile.path}::${imp.name}`) ?? null;
          }
        }
      }
      return null;
    }
    // Module call: mod.foo() or unaliased dotted import services.orders.foo()
    for (const imp of from.file.imports) {
      if (call.base === imp.alias) {
        const modName = imp.module ? `${imp.module}.${imp.name}` : imp.name;
        const targetFile = resolveImportFile(from.file, modName, imp.level);
        if (targetFile) {
          return fnByFileAndName.get(`${targetFile.path}::${call.name}`) ?? null;
        }
      } else if (imp.module === null && call.base && call.base.startsWith(`${imp.alias}.`)) {
        // e.g. `import services.orders` binds alias `services`; call base is `services.orders`.
        const isUnaliased = imp.name === imp.alias || imp.name.startsWith(`${imp.alias}.`);
        const suffix = call.base.slice(imp.alias.length);
        const modName = isUnaliased ? call.base : `${imp.name}${suffix}`;
        const targetFile = resolveImportFile(from.file, modName, imp.level);
        if (targetFile) {
          return fnByFileAndName.get(`${targetFile.path}::${call.name}`) ?? null;
        }
      }
    }
    return null;
  };

  // ---- Nodes & edges ----------------------------------------------------------------
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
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
    if (!known.label && label) known.label = label;
  };

  // Collect direct effects per function and calls between functions.
  const directEffectOf = new Map<string, string>();
  const callTargets = new Map<string, IndexedFn[]>();
  const calledIds = new Set<string>();
  const callRows: { from: IndexedFn; to: IndexedFn; call: PyCall }[] = [];

  for (const item of allFns) {
    if (isTestPath(item.file.path)) continue;
    for (const call of item.fn.calls) {
      if (call.effectKind && !directEffectOf.has(item.id)) {
        const what =
          call.effectKind === 'db'
            ? `${call.effectOp === 'write' ? 'writes to' : 'queries'} ${call.effectLabel ?? 'database'}`
            : `sends a request to ${call.effectLabel ?? 'external API'}`;
        directEffectOf.set(item.id, what);
      }
      const target = resolveCall(item, call);
      if (target && target.id !== item.id) {
        calledIds.add(target.id);
        callRows.push({ from: item, to: target, call });
        const list = callTargets.get(item.id) ?? [];
        list.push(target);
        callTargets.set(item.id, list);
      }
    }
  }

  // Transitive effect reach for N+1 detection.
  const reachEffect = (id: string, depth: number, seen: Set<string>): string | undefined => {
    if (seen.has(id)) return undefined;
    seen.add(id);
    const own = directEffectOf.get(id);
    if (own || depth === 0) return own;
    for (const next of callTargets.get(id) ?? []) {
      const hit = reachEffect(next.id, depth - 1, seen);
      if (hit) return hit;
    }
    return undefined;
  };

  // Detect N_PLUS_ONE_LOOP risks.
  const fnRisks = new Map<string, Risk[]>();
  const loopRisks = new Map<string, Risk[]>();
  const pushRisk = (map: Map<string, Risk[]>, key: string, risk: Risk) => {
    const list = map.get(key) ?? [];
    if (!list.some((r) => r.code === risk.code && r.startLine === risk.startLine && r.message === risk.message)) {
      list.push(risk);
    }
    map.set(key, list);
  };

  for (const item of allFns) {
    if (isTestPath(item.file.path)) continue;
    for (const call of item.fn.calls) {
      if (!call.loopId || !call.effectKind) continue;
      const fix =
        call.effectKind === 'external_api'
          ? 'Send one batched request if the service allows it.'
          : call.effectOp === 'write'
            ? 'Write all rows in one statement instead.'
            : 'Fetch all rows in one query before the loop.';
      const what =
        call.effectKind === 'db'
          ? `${call.effectOp === 'write' ? 'writes to' : 'queries'} ${call.effectLabel ?? 'database'}`
          : `sends a request to ${call.effectLabel ?? 'external API'}`;
      const risk: Risk = {
        code: 'N_PLUS_ONE_LOOP',
        message: `This loop ${what} on every iteration. ${fix}`,
        startLine: call.line,
        endLine: call.endLine,
      };
      pushRisk(loopRisks, call.loopId, risk);
      pushRisk(fnRisks, item.id, risk);
    }
  }
  for (const { from, to, call } of callRows) {
    if (!call.loopId) continue;
    const what = reachEffect(to.id, 3, new Set());
    if (what) {
      const risk: Risk = {
        code: 'N_PLUS_ONE_LOOP',
        message: `This loop calls ${to.fn.name}() on every iteration, and that ${what}.`,
        startLine: call.line,
        endLine: call.endLine,
      };
      pushRisk(loopRisks, call.loopId, risk);
      pushRisk(fnRisks, from.id, risk);
    }
  }

  // Create function, endpoint, effect, and loop nodes.
  const effectNodes = new Map<string, GraphNode>();
  let endpoints = 0;
  let functions = 0;
  let loopCount = 0;

  for (const item of allFns) {
    if (isTestPath(item.file.path)) continue;
    const { fn, file } = item;
    const isRoute = fn.routes.length > 0;
    const isDunder = fn.simpleName.startsWith('__') && fn.simpleName.endsWith('__');
    const isEntry = fn.simpleName === 'main' || isRoute || fn.hasDecorator || isDunder;
    const isDead = !isEntry && !calledIds.has(item.id) && !referencedEverywhere.has(fn.simpleName);
    if (isDead) {
      pushRisk(fnRisks, item.id, {
        code: 'DEAD_FUNCTION',
        message: `Nothing in the scanned files calls ${fn.name}().`,
        startLine: fn.startLine,
        endLine: fn.startLine,
      });
    }

    const risks = fnRisks.get(item.id) ?? [];
    const role = roleOf(file.path, fn);
    nodes.set(item.id, {
      id: item.id,
      type: role === 'service' ? 'service' : role === 'middleware' ? 'middleware' : 'function',
      label: fn.name,
      filePath: file.path,
      startLine: fn.startLine,
      endLine: fn.endLine,
      metadata: {
        params: fn.params,
        ...(fn.returnType ? { returnType: fn.returnType } : {}),
        riskFlags: [...new Set(risks.map((r) => r.code))],
        ...(risks.length ? { risks } : {}),
        role,
        async: fn.async,
        exported: !fn.simpleName.startsWith('_'),
        returns: fn.returns,
      },
    });
    functions++;

    // FastAPI / Flask endpoint nodes.
    for (const route of fn.routes) {
      const mountPrefix = route.router ? (mountedPrefixes.get(`${file.path}::${route.router}`) ?? '') : '';
      const fullPath = mountPrefix ? joinRoutePaths(mountPrefix, route.path) : route.path;
      const epId = allocId(`py:ep:${route.method}:${fullPath}:${file.path}`);
      nodes.set(epId, {
        id: epId,
        type: 'endpoint',
        label: `${route.method} ${fullPath}`,
        filePath: file.path,
        startLine: fn.startLine,
        endLine: fn.endLine,
        metadata: {
          httpMethod: route.method,
          route: fullPath,
          framework: route.framework,
          riskFlags: [...new Set(risks.map((r) => r.code))],
          chain: [item.id],
          steps: [fn.name],
        },
      });
      addEdge(epId, item.id, 'routes_to', `${route.method} ${fullPath}`, { endpointId: epId, line: fn.startLine });
      endpoints++;
    }

    // DB / external API effect nodes and edges.
    for (const call of fn.calls) {
      if (!call.effectKind) continue;
      const label = call.effectLabel ?? (call.effectKind === 'db' ? 'database' : 'external API');
      const eKey = `py:${call.effectKind}:${label}`;
      let eNode = effectNodes.get(eKey);
      if (!eNode) {
        eNode = {
          id: eKey,
          type: call.effectKind,
          label,
          filePath: file.path,
          startLine: call.line,
          endLine: call.endLine,
          metadata: { riskFlags: [], callSites: [] },
        };
        effectNodes.set(eKey, eNode);
        nodes.set(eKey, eNode);
      }
      const site: CallSite = { filePath: file.path, line: call.line, endLine: call.endLine, text: call.text };
      eNode.metadata.callSites!.push(site);
      const edgeType: GraphEdge['type'] =
        call.effectKind === 'db' ? (call.effectOp === 'write' ? 'writes_db' : 'reads_db') : 'calls';
      addEdge(item.id, eKey, edgeType, call.text, { line: call.line });
    }

    // Loop nodes for loops that carry a risk.
    for (const loop of fn.loops) {
      const lRisks = loopRisks.get(loop.id);
      if (!lRisks?.length) continue;
      nodes.set(loop.id, {
        id: loop.id,
        type: 'loop',
        label: `${loop.kind} loop`,
        filePath: file.path,
        startLine: loop.line,
        endLine: loop.endLine,
        metadata: {
          parentId: item.id,
          loopKind: loop.kind,
          riskFlags: [...new Set(lRisks.map((r) => r.code))],
          risks: lRisks,
        },
      });
      addEdge(item.id, loop.id, 'contains', loop.kind, { line: loop.line });
      loopCount++;
    }
  }

  for (const { from, to, call } of callRows) {
    addEdge(from.id, to.id, 'calls', `${to.fn.name}()`, { line: call.line });
  }

  const riskCounts: Record<RiskCode, number> = { N_PLUS_ONE_LOOP: 0, DEAD_FUNCTION: 0, UNHANDLED_ASYNC: 0 };
  for (const node of nodes.values()) {
    for (const r of node.metadata.risks ?? []) {
      // Match JS analyzer: count N_PLUS_ONE_LOOP from significant loop nodes only.
      if (r.code === 'N_PLUS_ONE_LOOP' && node.type !== 'loop') continue;
      riskCounts[r.code]++;
    }
  }

  const graph: CodeGraph = {
    schemaVersion: SCHEMA_VERSION,
    root,
    name: path.basename(root),
    branch: null,
    generatedAt: new Date().toISOString(),
    nodes: [...nodes.values()],
    edges: [...edges.values()],
    stats: {
      files: parsed.length,
      functions,
      endpoints,
      pages: 0,
      components: 0,
      loops: loopCount,
      risks: riskCounts,
      durationMs: Date.now() - started,
    },
    notices,
  };

  const indexedById = new Map(allFns.map((f) => [f.id, f]));

  return {
    graph,
    flow(functionId: string): FlowGraph | null {
      const item = indexedById.get(functionId);
      if (!item) return null;
      return buildPyFlow(item, resolveCall, fnRisks.get(functionId) ?? []);
    },
    source(filePath: string): string | null {
      return sources.get(filePath) ?? null;
    },
  };
}

function buildPyFlow(
  item: IndexedFn,
  resolveCall: (from: IndexedFn, call: PyCall) => IndexedFn | null,
  risks: Risk[],
): FlowGraph {
  const fNodes: FlowNode[] = [
    {
      id: 'entry',
      kind: 'entry',
      label: item.fn.name,
      detail: item.fn.params.join(', '),
      filePath: item.file.path,
      startLine: item.fn.startLine,
      endLine: item.fn.startLine,
      awaits: item.fn.async,
      text: item.fn.name,
      risks: [],
    },
  ];
  const fEdges: FlowEdge[] = [];
  const edgeIds = new Set<string>();
  const addFlowEdge = (source: string, target: string, label: string, back = false) => {
    const id = `${source}→${target}${back ? ':back' : ''}`;
    if (edgeIds.has(id)) return;
    edgeIds.add(id);
    fEdges.push({ id, source, target, label, ...(back ? { back: true } : {}) });
  };

  for (const step of item.fn.steps) {
    let callsId: string | undefined;
    if (step.callName) {
      const target = resolveCall(item, {
        name: step.callName,
        base: step.callBase ?? null,
        text: step.label,
        line: step.startLine,
        endLine: step.endLine,
        awaits: step.awaits,
        loopId: null,
        effectKind: step.touches ?? null,
        effectOp: null,
        effectLabel: null,
      });
      if (target) callsId = target.id;
    }
    const stepRisks = risks.filter((r) => r.startLine >= step.startLine && r.startLine <= step.endLine);
    fNodes.push({
      id: step.id,
      kind: step.kind,
      label: step.label,
      detail: step.detail,
      filePath: item.file.path,
      startLine: step.startLine,
      endLine: step.endLine,
      awaits: step.awaits,
      ...(step.touches ? { touches: step.touches } : {}),
      ...(callsId ? { callsId } : {}),
      text: step.text,
      ...(step.inside ? { inside: step.inside } : {}),
      risks: stepRisks,
    });
  }

  // Group steps by parent container (undefined = top-level) and side.
  const childrenOf = (parentId: string | undefined, side?: string) =>
    item.fn.steps.filter((s) => s.inside?.id === parentId && (side === undefined || s.inside?.side === side));

  type Exit = { id: string; label: string };
  type LoopCtx = { id: string; breaks: Exit[] };
  const connectSeq = (seq: typeof item.fn.steps, entries: Exit[], loopCtx?: LoopCtx): Exit[] => {
    let current = entries;
    for (const step of seq) {
      if (!current.length) break;
      for (const pred of current) addFlowEdge(pred.id, step.id, pred.label);

      if (step.kind === 'return' || step.kind === 'throw') {
        current = [];
      } else if (step.control === 'break' && loopCtx) {
        loopCtx.breaks.push({ id: step.id, label: 'break' });
        current = [];
      } else if (step.control === 'continue' && loopCtx) {
        addFlowEdge(step.id, loopCtx.id, 'continue', true);
        current = [];
      } else if (step.kind === 'loop') {
        const innerLoop: LoopCtx = { id: step.id, breaks: [] };
        const body = childrenOf(step.id, 'each');
        const bodyExits = connectSeq(body, [{ id: step.id, label: 'each' }], innerLoop);
        for (const e of bodyExits) addFlowEdge(e.id, step.id, 'next', true);
        const elseSteps = childrenOf(step.id, 'else');
        const doneExits = elseSteps.length
          ? connectSeq(elseSteps, [{ id: step.id, label: 'done' }], loopCtx)
          : [{ id: step.id, label: 'done' }];
        current = [...doneExits, ...innerLoop.breaks];
      } else if (step.kind === 'branch' && step.label !== 'else') {
        const yes = childrenOf(step.id, 'yes');
        const no = childrenOf(step.id, 'no');
        const exits: Exit[] = [];
        exits.push(...(yes.length ? connectSeq(yes, [{ id: step.id, label: 'yes' }], loopCtx) : [{ id: step.id, label: 'yes' }]));
        exits.push(...(no.length ? connectSeq(no, [{ id: step.id, label: 'no' }], loopCtx) : [{ id: step.id, label: 'no' }]));
        current = exits;
      } else if (step.kind === 'try') {
        const tryBody = childrenOf(step.id, 'try');
        const catches = childrenOf(step.id, 'catch');
        const elseNodes = childrenOf(step.id, 'else');
        const finNodes = childrenOf(step.id, 'finally');
        let exits: Exit[] = tryBody.length ? connectSeq(tryBody, [{ id: step.id, label: 'try' }], loopCtx) : [{ id: step.id, label: 'try' }];
        if (elseNodes.length) {
          const eNode = elseNodes[0]!;
          for (const pred of exits) addFlowEdge(pred.id, eNode.id, 'ok');
          exits = connectSeq(childrenOf(eNode.id, 'else'), [{ id: eNode.id, label: '' }], loopCtx);
        }
        for (const cNode of catches) {
          addFlowEdge(step.id, cNode.id, 'catch');
          exits.push(...connectSeq(childrenOf(cNode.id, 'catch'), [{ id: cNode.id, label: '' }], loopCtx));
        }
        if (finNodes.length) {
          const fNode = finNodes[0]!;
          for (const pred of exits) addFlowEdge(pred.id, fNode.id, 'finally');
          exits = connectSeq(childrenOf(fNode.id, 'finally'), [{ id: fNode.id, label: '' }], loopCtx);
        }
        current = exits;
      } else {
        current = [{ id: step.id, label: '' }];
      }
    }
    return current;
  };

  connectSeq(childrenOf(undefined), [{ id: 'entry', label: '' }]);
  return { functionId: item.id, nodes: fNodes, edges: fEdges };
}

function emptyAnalysis(root: string, notices: string[], sources: Map<string, string>, started: number): Analysis {
  return {
    graph: {
      schemaVersion: SCHEMA_VERSION,
      root,
      name: path.basename(root),
      branch: null,
      generatedAt: new Date().toISOString(),
      nodes: [],
      edges: [],
      stats: {
        files: 0,
        functions: 0,
        endpoints: 0,
        pages: 0,
        components: 0,
        loops: 0,
        risks: { N_PLUS_ONE_LOOP: 0, DEAD_FUNCTION: 0, UNHANDLED_ASYNC: 0 },
        durationMs: Date.now() - started,
      },
      notices,
    },
    flow: () => null,
    source: (filePath) => sources.get(filePath) ?? null,
  };
}
