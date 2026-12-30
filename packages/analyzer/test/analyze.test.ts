import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyze } from '../src/index.js';

const fixture = (name: string) => analyze(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url)));
const shop = fixture('shop');
const next = fixture('next');
const node = (g: typeof shop, label: string) => {
  const hit = g.graph.nodes.find((n) => n.label === label);
  if (!hit) throw new Error(`No node ${label}. Have: ${g.graph.nodes.map((n) => n.label).join(' | ')}`);
  return hit;
};
const chain = (g: typeof shop, label: string) =>
  node(g, label).metadata.chain!.map((id) => g.graph.nodes.find((n) => n.id === id)!.label);
const edge = (g: typeof shop, from: string, to: string) =>
  g.graph.edges.find((e) => e.source === node(g, from).id && e.target === node(g, to).id);
const flagged = (g: typeof shop, code: string, loops = false) =>
  g.graph.nodes.filter((n) => (n.type === 'loop') === loops && n.metadata.riskFlags.includes(code as never)).map((n) => n.label).sort();

describe('routes', () => {
  it('finds every endpoint with its full mounted path, and nothing else', () => {
    expect(shop.graph.nodes.filter((n) => n.type === 'endpoint').map((n) => n.label).sort()).toEqual([
      'DELETE /api/v1/orders/:id',
      'GET /api/v1/orders/:id',
      'GET /api/v1/orders/public',
      'GET /health',
      'POST /api/v1/orders/checkout',
      'PUT /api/v1/cart',
    ]);
  });
  it('orders middleware and applies router.use only to later routes', () => {
    expect(chain(shop, 'POST /api/v1/orders/checkout')).toEqual(['requestLog', 'authMiddleware', 'validateBody', 'checkout']);
    expect(chain(shop, 'GET /api/v1/orders/public')).toEqual(['requestLog', 'listPublic']);
    expect(chain(shop, 'GET /api/v1/orders/:id')).toEqual(['requestLog', 'authMiddleware', 'getOrder']);
    expect(node(shop, 'GET /health').metadata.globalMiddleware).toEqual(['helmet']);
  });
  it('labels the wiring with the data that moves', () => {
    const edges = shop.graph.edges.filter((e) => e.metadata?.endpointId === 'endpoint:POST /api/v1/orders/checkout');
    expect(edges.map((e) => e.label)).toEqual(['', '', 'checkoutSchema', 'req.body, req.user.id']);
  });
  it('reads Next.js app and pages routes', () => {
    expect(next.graph.nodes.filter((n) => n.type === 'endpoint').map((n) => n.label).sort()).toEqual([
      'ALL /api/users',
      'GET /api/orders/:id',
    ]);
  });
});

describe('calls and effects', () => {
  it('follows calls across files into tables and services', () => {
    expect(edge(shop, 'checkout', 'createOrder')).toMatchObject({ type: 'calls', label: 'req.body, req.user.id' });
    expect(edge(shop, 'createOrder', 'products')?.type).toBe('reads_db');
    expect(edge(shop, 'createOrder', 'orders')?.type).toBe('writes_db');
    expect(edge(shop, 'createOrder', 'Stripe')?.type).toBe('data_flow');
    expect(edge(shop, 'sendReceipt', 'api.mail.test')).toBeTruthy();
    expect(edge(shop, 'CartService.replaceCart', 'CartService.check')).toBeTruthy();
    expect(node(shop, 'orders').metadata.role).toBe('PostgreSQL');
  });
  it('marks injected calls it can only match by name', () => {
    const e = edge(shop, 'PUT /api/v1/cart handler', 'CartService.replaceCart');
    expect(e?.metadata?.inferred).toBe(true);
  });
  it('resolves tsconfig aliases, Prisma models and own endpoints', () => {
    expect(edge(next, 'GET', 'order')?.type).toBe('reads_db');
    expect(edge(next, 'Page.load', 'GET /api/orders/:id')?.type).toBe('data_flow');
  });
  it('credits thin SQL and fetch helpers to their callers', () => {
    expect(edge(shop, 'archive', 'archives')?.type).toBe('writes_db');
    expect(edge(next, 'Page', 'GET /api/orders/:id')?.type).toBe('data_flow');
  });
  it('keeps source folders named like build output, and says what it skipped', () => {
    expect(node(shop, 'vendorRate').filePath).toBe('src/vendor/rate.ts');
    expect(node(shop, 'buildInvoice').filePath).toBe('src/build/invoice.ts');
    expect(shop.graph.nodes.some((n) => n.filePath?.startsWith('build/'))).toBe(false);
    expect(shop.graph.notices.join('\n')).toContain('Skipped build output: build.');
  });
  it('reports routes whose path is only known at runtime', () => {
    expect(shop.graph.notices.join('\n')).toContain('src/routes/spa.ts:4');
  });
  it('respects a nested .gitignore and survives syntax errors', () => {
    expect(shop.graph.nodes.some((n) => n.label === 'shouldBeIgnored')).toBe(false);
    expect(shop.graph.notices.join()).toContain('src/broken.ts');
  });
});

describe('risk rules', () => {
  it('N_PLUS_ONE_LOOP: direct, one call away and in map callbacks only', () => {
    expect(flagged(shop, 'N_PLUS_ONE_LOOP')).toEqual(['createOrder', 'loadMany']);
    expect(flagged(shop, 'N_PLUS_ONE_LOOP', true)).toEqual(['for (const item of input.items)', 'ids.map(…)']);
    expect(flagged(next, 'N_PLUS_ONE_LOOP')).toEqual(['handler']);
  });
  it('DEAD_FUNCTION: ignores aliases, tables, defaults and handlers', () => {
    expect(flagged(shop, 'DEAD_FUNCTION')).toEqual(['CartService.neverCalled', 'orphan', 'stillFound']);
    expect(flagged(next, 'DEAD_FUNCTION')).toEqual([]);
  });
  it('UNHANDLED_ASYNC: ignores wrapped, caught and Next handlers', () => {
    expect(flagged(shop, 'UNHANDLED_ASYNC')).toEqual(['checkout']);
    expect(node(shop, 'checkout').metadata.risks!.map((r) => r.startLine)).toEqual([5, 6]);
    expect(flagged(next, 'UNHANDLED_ASYNC')).toEqual([]);
  });
});

describe('control flow', () => {
  it('draws loops, branches, try/catch and exits with exact lines', () => {
    const flow = shop.flow(node(shop, 'flowSample').id)!;
    expect(flow.nodes.map((n) => `${n.kind}:${n.startLine}-${n.endLine}`)).toEqual([
      'entry:13-26', 'step:14-14', 'loop:15-19', 'branch:16-16', 'branch:17-17', 'step:18-18',
      'try:20-22', 'call:21-21', 'catch:22-24', 'return:23-23', 'return:25-25',
    ]);
    const by = (kind: string, i = 0) => flow.nodes.filter((n) => n.kind === kind)[i]!.id;
    const has = (s: string, t: string, label: string) => flow.edges.some((e) => e.source === s && e.target === t && e.label === label);
    expect(has(by('branch'), by('loop'), 'yes')).toBe(true); // continue
    expect(has(by('branch', 1), by('try'), 'yes')).toBe(true); // break
    expect(has(by('loop'), by('try'), 'done')).toBe(true);
    expect(has(by('try'), by('catch'), 'on error')).toBe(true);
  });
  it('tells which project function each step calls', () => {
    const flow = shop.flow(node(shop, 'flowSample').id)!;
    expect(flow.nodes.find((n) => n.startLine === 21)?.callsId).toBe(node(shop, 'helper').id);
    expect(flow.nodes.find((n) => n.startLine === 18)?.callsId).toBeUndefined();
    const respond = shop.flow(node(shop, 'respond').id)!;
    expect(respond.nodes.at(-1)?.callsId).toBe(node(shop, 'helper').id); // Not the wrapper around it.
  });
  it('shares loop ids with the graph so the two views stay in sync', () => {
    const loop = node(shop, 'for (const item of input.items)');
    const flow = shop.flow(loop.metadata.parentId!)!;
    expect(flow.nodes.find((n) => n.id === loop.id)?.risks).toHaveLength(1);
  });
});
