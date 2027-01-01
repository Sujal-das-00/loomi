import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyze } from '../src/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const pythonFixture = path.join(here, 'fixtures', 'python');

function withTempPy(files: Record<string, string>, run: (dir: string) => void) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loomi-py-test-'));
  try {
    for (const [rel, code] of Object.entries(files)) {
      const full = path.join(dir, rel);
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, code, 'utf8');
    }
    run(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('Python analyzer', () => {
  it('maps FastAPI routes, cross-file calls, DB/HTTP effects, risks, and control flow', () => {
    const analysis = analyze(pythonFixture);
    const { graph } = analysis;

    expect(graph.stats.files).toBe(2);
    expect(graph.stats.endpoints).toBe(2);
    expect(graph.nodes.some((n) => n.type === 'endpoint' && n.label === 'GET /orders')).toBe(true);
    expect(graph.nodes.some((n) => n.type === 'endpoint' && n.label === 'POST /orders/sync')).toBe(true);

    const getOrders = graph.nodes.find((n) => n.label === 'get_orders');
    const listOrders = graph.nodes.find((n) => n.label === 'list_orders_with_items');
    const fetchItems = graph.nodes.find((n) => n.label === 'fetch_items');
    const unused = graph.nodes.find((n) => n.label === 'unused_helper');

    expect(getOrders).toBeDefined();
    expect(listOrders).toBeDefined();
    expect(fetchItems).toBeDefined();
    expect(unused?.metadata.riskFlags).toContain('DEAD_FUNCTION');

    // Stable IDs do not embed line numbers
    expect(getOrders!.id).toBe('py:app.py:get_orders');

    // Cross-file call edges
    expect(graph.edges.some((e) => e.source === getOrders!.id && e.target === listOrders!.id && e.type === 'calls')).toBe(true);
    expect(graph.edges.some((e) => e.source === listOrders!.id && e.target === fetchItems!.id && e.type === 'calls')).toBe(true);

    // Transitive N+1 loop risk detected and counted once per significant loop node
    expect(listOrders?.metadata.riskFlags).toContain('N_PLUS_ONE_LOOP');
    expect(graph.stats.loops).toBe(1);
    expect(graph.stats.risks.N_PLUS_ONE_LOOP).toBe(1);

    // External API node detected
    expect(graph.nodes.some((n) => n.type === 'external_api' && n.label === 'api.example.com')).toBe(true);

    // Return step preserves callee link (`callsId`)
    const getOrdersFlow = analysis.flow(getOrders!.id);
    const retStep = getOrdersFlow?.nodes.find((n) => n.kind === 'return');
    expect(retStep?.callsId).toBe(listOrders!.id);

    // Control flow graph has loop and back edge
    const flow = analysis.flow(listOrders!.id);
    expect(flow).not.toBeNull();
    expect(flow!.nodes.some((n) => n.kind === 'loop')).toBe(true);
    expect(flow!.nodes.some((n) => n.kind === 'return')).toBe(true);
    expect(flow!.edges.some((e) => e.back)).toBe(true);

    // Source lookup works
    expect(analysis.source('app.py')).toContain('@router.get("/orders")');
    expect(analysis.source('missing.py')).toBeNull();
  });

  it('handles dotted imports, keyword routes, comprehensions, while conditions, try/else, long step text, and if/else returns', () => {
    withTempPy(
      {
        'services/__init__.py': '',
        'services/orders.py': 'def load(db, x):\n    return db.get(x)\n',
        'app.py': [
          'import services.orders',
          'from fastapi import APIRouter',
          'router = APIRouter()',
          '@router.get(path="/users")',
          'def users(db, ids):',
          '    return [db.get(i) for i in ids]',
          'def poll(db):',
          '    while db.get(1):',
          '        break',
          'def dotted(db):',
          '    return services.orders.load(db, 1)',
          'def try_else(db):',
          '    try:',
          '        x = 1',
          '    except ValueError:',
          '        return 0',
          '    else:',
          '        db.get(x)',
          'def branch_returns(flag):',
          '    if flag:',
          '        return 1',
          '    else:',
          '        return 2',
          'def long_call(fn):',
          `    return fn("${'a'.repeat(120)}X")`,
        ].join('\n'),
      },
      (dir) => {
        const analysis = analyze(dir);
        const { graph } = analysis;

        // Keyword route path
        expect(graph.nodes.some((n) => n.type === 'endpoint' && n.label === 'GET /users')).toBe(true);

        // Comprehension and while condition produce N+1 warnings
        const usersFn = graph.nodes.find((n) => n.label === 'users');
        const pollFn = graph.nodes.find((n) => n.label === 'poll');
        expect(usersFn?.metadata.riskFlags).toContain('N_PLUS_ONE_LOOP');
        expect(pollFn?.metadata.riskFlags).toContain('N_PLUS_ONE_LOOP');
        expect(graph.stats.risks.N_PLUS_ONE_LOOP).toBe(graph.stats.loops);

        // Unaliased dotted import resolves call edge
        const dottedFn = graph.nodes.find((n) => n.label === 'dotted');
        const loadFn = graph.nodes.find((n) => n.label === 'load');
        expect(graph.edges.some((e) => e.source === dottedFn!.id && e.target === loadFn!.id && e.type === 'calls')).toBe(true);

        // try ... else visits DB call
        const tryElseFn = graph.nodes.find((n) => n.label === 'try_else');
        expect(graph.edges.some((e) => e.source === tryElseFn!.id && e.type === 'reads_db')).toBe(true);

        // if/else where both arms return has NO edge from return 1 to return 2
        const branchFn = graph.nodes.find((n) => n.label === 'branch_returns');
        const branchFlow = analysis.flow(branchFn!.id)!;
        const ret1 = branchFlow.nodes.find((n) => n.label.includes('return 1'))!;
        const ret2 = branchFlow.nodes.find((n) => n.label.includes('return 2'))!;
        expect(branchFlow.edges.some((e) => e.source === ret1.id && e.target === ret2.id)).toBe(false);

        // Full normalized comparison text is not clipped to 100 chars
        const longFn = graph.nodes.find((n) => n.label === 'long_call');
        const longFlow = analysis.flow(longFn!.id)!;
        const longStep = longFlow.nodes.find((n) => n.kind === 'return')!;
        expect(longStep.label.length).toBeLessThanOrEqual(100);
        expect(longStep.text.endsWith('X")')).toBe(true);
      },
    );
  });

  it('combines APIRouter and include_router prefixes, and Flask Blueprint url_prefix', () => {
    withTempPy(
      {
        'routers/__init__.py': '',
        'routers/orders.py': [
          'from fastapi import APIRouter',
          'router = APIRouter(prefix="/orders")',
          '@router.get("/open")',
          'def open_orders():',
          '    return []',
        ].join('\n'),
        'app.py': [
          'from fastapi import FastAPI',
          'from flask import Blueprint, Flask',
          'from routers.orders import router as orders_router',
          'app = FastAPI()',
          'app.include_router(orders_router, prefix="/api")',
          'bp = Blueprint("items", __name__, url_prefix="/items")',
          '@bp.route("/list")',
          'def list_items():',
          '    return []',
          'flask_app = Flask(__name__)',
          'flask_app.register_blueprint(bp, url_prefix="/v2")',
        ].join('\n'),
      },
      (dir) => {
        const { graph } = analyze(dir);
        const endpoints = graph.nodes.filter((n) => n.type === 'endpoint').map((n) => n.label);
        expect(endpoints).toContain('GET /api/orders/open');
        expect(endpoints).toContain('GET /v2/items/list');
      },
    );
  });

  it('wires break out of a loop and continue back to the loop start', () => {
    withTempPy(
      {
        'loops.py': [
          'def scan(items):',
          '    for item in items:',
          '        if item < 0:',
          '            continue',
          '        if item > 10:',
          '            break',
          '    return 0',
        ].join('\n'),
      },
      (dir) => {
        const analysis = analyze(dir);
        const fn = analysis.graph.nodes.find((n) => n.label === 'scan')!;
        const flow = analysis.flow(fn.id)!;
        const loop = flow.nodes.find((n) => n.kind === 'loop')!;
        const cont = flow.nodes.find((n) => n.label === 'continue')!;
        const brk = flow.nodes.find((n) => n.label === 'break')!;
        const ret = flow.nodes.find((n) => n.kind === 'return')!;

        expect(flow.edges.some((e) => e.source === cont.id && e.target === loop.id && e.back)).toBe(true);
        expect(flow.edges.some((e) => e.source === brk.id && e.target === ret.id)).toBe(true);
        expect(flow.edges.some((e) => e.source === brk.id && e.target === loop.id)).toBe(false);
      },
    );
  });

  it('creates one database node per chained query', () => {
    withTempPy(
      {
        'repo.py': [
          'def get_order(session, order_id):',
          '    return session.query("orders").filter_by(id=order_id).first()',
        ].join('\n'),
      },
      (dir) => {
        const { graph } = analyze(dir);
        const dbNodes = graph.nodes.filter((n) => n.type === 'db');
        expect(dbNodes).toHaveLength(1);
        expect(dbNodes[0]!.label).toBe('orders');
        const dbEdges = graph.edges.filter((e) => e.target === dbNodes[0]!.id);
        expect(dbEdges).toHaveLength(1);
        expect(dbEdges[0]!.metadata?.count).toBe(1);
      },
    );
  });

  it('keeps full condition text for if, for, and while steps while clipping only labels', () => {
    const longCond = `${'a'.repeat(70)} and flag_end`;
    const longIter = `items_${'b'.repeat(60)}_end`;
    withTempPy(
      {
        'conds.py': [
          'def f(flag_end):',
          `    if ${longCond}:`,
          '        pass',
          `    for x in ${longIter}:`,
          '        pass',
          `    while ${longCond}:`,
          '        break',
        ].join('\n'),
      },
      (dir) => {
        const analysis = analyze(dir);
        const fn = analysis.graph.nodes.find((n) => n.label === 'f')!;
        const flow = analysis.flow(fn.id)!;

        const ifStep = flow.nodes.find((n) => n.label.startsWith('if '))!;
        const forStep = flow.nodes.find((n) => n.label.startsWith('for '))!;
        const whileStep = flow.nodes.find((n) => n.label.startsWith('while '))!;

        expect(ifStep.label).toContain('…');
        expect(ifStep.text).toBe(`if ${longCond}`);

        expect(forStep.label).toContain('…');
        expect(forStep.text).toBe(`for x in ${longIter}`);

        expect(whileStep.label).toContain('…');
        expect(whileStep.text).toBe(`while ${longCond}`);
      },
    );
  });
});
